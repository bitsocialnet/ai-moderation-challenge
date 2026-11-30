#!/usr/bin/env node
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createReadStream } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { liveEvaluation, validateCorpus } from "./moderation-evaluate.mjs";
import { fixtureOrigin } from "./moderation-generate-fixtures.mjs";

const endpoint = "https://generativelanguage.googleapis.com/v1beta/decisions";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const filePattern = /^\d{3}\.(mp3|mp4|pdf|jpeg)$/;
const mimeByExtension = { mp3: "audio/mpeg", mp4: "video/mp4", pdf: "application/pdf", jpeg: "image/jpeg" };
const maxTotalBytes = 64 * 1024 * 1024;

export async function loadFixtureManifest(path) {
    const root = await realpath(dirname(resolve(path)));
    // Parse and hash the same bytes so a replaced manifest cannot pair with another digest.
    const manifestBytes = await readFile(path);
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    if (
        manifest.version !== 1 ||
        manifest.kind !== "moderation-synthetic-fixtures" ||
        manifest.transport !== "subprocess-exact-map-https" ||
        !Array.isArray(manifest.assets) ||
        !manifest.assets.length ||
        manifest.assets.length > 12
    )
        throw new Error("Invalid local fixture manifest");
    validateCorpus(manifest.corpus);
    if (manifest.corpus.cases.length > 40 || manifest.corpus.cases.some((item) => item.provenance !== "synthetic"))
        throw new Error("Only bounded authored synthetic cases are accepted");
    const fixtures = new Map();
    let totalBytes = 0;
    for (const asset of manifest.assets) {
        if (
            !asset ||
            !filePattern.test(asset.file) ||
            asset.url !== `${fixtureOrigin}/asset/${asset.file}` ||
            fixtures.has(asset.url) ||
            mimeByExtension[asset.file.split(".").at(-1)] !== asset.mimeType ||
            !/^[a-f0-9]{64}$/.test(asset.sha256) ||
            !Number.isSafeInteger(asset.byteLength) ||
            asset.byteLength < 1 ||
            asset.byteLength > 15 * 1024 * 1024
        )
            throw new Error("Invalid local fixture identity");
        const localPath = await realpath(join(root, asset.file));
        if (!localPath.startsWith(root + sep)) throw new Error("Fixture escapes the selected directory");
        // `end` is inclusive: read one byte past the declared size or remaining budget, so excess fails without buffering it.
        const chunks = [];
        for await (const chunk of createReadStream(localPath, { end: Math.min(asset.byteLength, maxTotalBytes - totalBytes) }))
            chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        totalBytes += bytes.length;
        if (totalBytes > maxTotalBytes || bytes.length !== asset.byteLength || hash(bytes) !== asset.sha256)
            throw new Error("Local fixture hash or size mismatch");
        fixtures.set(asset.url, { bytes, mimeType: asset.mimeType });
    }
    for (const { publication } of manifest.corpus.cases) {
        if (publication.gallery || (publication.link && !fixtures.has(publication.link)))
            throw new Error("Only exact selected local fixture links are accepted");
    }
    return { manifest, fixtures, manifestSha256: hash(manifestBytes) };
}

// Install only in this short-lived CLI process. The production loader still checks
// public destinations, bytes, MIME/signature and limits; no socket or DNS is used.
export function createFixtureRequest(fixtures, counters) {
    return (url, options, callback) => {
        const fixture = fixtures.get(String(url));
        if (!fixture || new URL(String(url)).origin !== fixtureOrigin || options.method !== "GET")
            throw new Error("Unmapped media request blocked");
        const response = Object.assign(Readable.from([fixture.bytes]), {
            statusCode: 200,
            headers: { "content-type": fixture.mimeType, "content-length": String(fixture.bytes.length) },
            complete: true
        });
        const client = Object.assign(new EventEmitter(), {
            destroy() {
                response.destroy();
                return client;
            },
            end() {
                queueMicrotask(() => {
                    if (options.signal?.aborted) {
                        client.emit("error", new Error("Fixture request aborted"));
                        return;
                    }
                    counters.requests++;
                    counters.bytes += fixture.bytes.length;
                    callback(response);
                });
                return client;
            }
        });
        return client;
    };
}

export async function fixtureEvaluationMain(args) {
    const flags = {};
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (Object.hasOwn(flags, flag)) throw new Error("Duplicate option");
        if (flag === "--live") flags[flag] = true;
        else if (["--manifest", "--profile", "--rates", "--max-requests", "--max-request-bytes"].includes(flag) && args[i + 1])
            flags[flag] = args[++i];
        else throw new Error("Unknown option or missing value");
    }
    if (!flags["--manifest"]) throw new Error("Explicit --manifest required");
    if (!flags["--live"] && Object.keys(flags).some((flag) => flag !== "--manifest")) throw new Error("Live settings require --live");
    const { manifest, fixtures, manifestSha256 } = await loadFixtureManifest(flags["--manifest"]);
    if (!flags["--live"]) {
        console.log(
            JSON.stringify(
                {
                    mode: "offline-fixture-validation",
                    cases: manifest.corpus.cases.length,
                    assets: fixtures.size,
                    manifestSha256,
                    message: "Hashes and corpus shape validated. No provider request or accuracy claim."
                },
                null,
                2
            )
        );
        return;
    }
    if (!flags["--profile"]) throw new Error("Live profile required");
    const profile = JSON.parse(await readFile(flags["--profile"], "utf8"));
    if (
        profile.options?.apiFormat !== "google-decisions" ||
        profile.options?.apiUrl !== endpoint ||
        profile.options?.inspectMedia !== "true" ||
        Object.keys(profile.options).some((key) => /jev|triage|fallback|reviewer/i.test(key))
    )
        throw new Error("Only direct official Google Decisions media profiles are accepted");
    const counters = { requests: 0, bytes: 0 };
    const originalRequest = https.request;
    const originalFetch = globalThis.fetch;
    let report;
    try {
        https.request = createFixtureRequest(fixtures, counters);
        syncBuiltinESMExports();
        const { default: factory } = await import("../dist/index.js");
        report = await liveEvaluation(manifest.corpus, profile, {
            factory,
            maxRequests: Number(flags["--max-requests"]),
            maxRequestBytes: Number(flags["--max-request-bytes"]),
            rates: flags["--rates"] ? JSON.parse(await readFile(flags["--rates"], "utf8")) : undefined,
            runtimeSha256: hash(await readFile(new URL("../dist/index.js", import.meta.url))),
            fetchImpl: async (url, init) => {
                if (String(url) !== endpoint) throw new Error("Unofficial provider destination blocked");
                return originalFetch(url, { ...init, redirect: "error" });
            }
        });
    } finally {
        https.request = originalRequest;
        syncBuiltinESMExports();
    }
    report.syntheticFixtureTransport = {
        version: 1,
        manifestSha256,
        ...counters,
        note: "Only exact local manifest URLs were served in-process. This tests real loader/payload/classifier behavior, not network acquisition, public hosting, or acquisition latency. Labels are authored synthetic interpretations."
    };
    console.log(JSON.stringify(report, null, 2));
    if (
        report.budgetExceeded ||
        report.comparison.errors ||
        report.comparison.missing ||
        report.comparison.falseAllows ||
        report.comparison.falseReviews
    )
        process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
    fixtureEvaluationMain(process.argv.slice(2)).catch(() => {
        console.error(
            "Fixture evaluation failed. Check the explicit local manifest, build, official profile, live gate and budgets; private content is not printed."
        );
        process.exitCode = 1;
    });
