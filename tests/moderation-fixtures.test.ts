import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { createFixtureRequest, fixtureEvaluationMain, loadFixtureManifest } from "../scripts/moderation-fixture-evaluate.mjs";
import { fixtureOrigin } from "../scripts/moderation-generate-fixtures.mjs";

const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const url = `${fixtureOrigin}/asset/001.jpeg`;
const asset = {
    file: "001.jpeg",
    url,
    mimeType: "image/jpeg",
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
};
const manifest = () => ({
    version: 1,
    kind: "moderation-synthetic-fixtures",
    transport: "subprocess-exact-map-https",
    assets: [{ ...asset }],
    corpus: {
        version: 1,
        cases: [
            {
                id: "fixture",
                expected: "allow",
                provenance: "synthetic",
                rationale: "Authored boundary control.",
                rules: ["Allow nonsexual artwork."],
                publication: { kind: "post", title: "Media attachment", link: url, linkHtmlTagName: "img" }
            }
        ]
    }
});

async function withFixture(run: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), "moderation-fixture-test-"));
    try {
        await writeFile(join(root, asset.file), bytes);
        await writeFile(join(root, "manifest.json"), JSON.stringify(manifest()));
        await run(root);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

test("selected local fixtures are verified by hash and cannot fetch an unlisted URL", () =>
    withFixture(async (root) => {
        const { fixtures } = await loadFixtureManifest(join(root, "manifest.json"));
        const counters = { requests: 0, bytes: 0 };
        const request = createFixtureRequest(fixtures, counters);
        assert.throws(() => request("https://example.org/private.jpeg", { method: "GET" }, () => {}), /Unmapped/);
        assert.throws(() => request(url, { method: "POST" }, () => {}), /Unmapped/);
        const response = await new Promise<import("node:http").IncomingMessage>((resolve) =>
            request(new URL(url), { method: "GET" }, resolve).end()
        );
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), bytes);
        assert.equal(response.headers["content-type"], "image/jpeg");
        assert.deepEqual(counters, { requests: 1, bytes: bytes.length });
    }));

test("modified bytes and escaping symlinks fail before any provider request", () =>
    withFixture(async (root) => {
        await writeFile(join(root, asset.file), Buffer.from("changed"));
        await assert.rejects(loadFixtureManifest(join(root, "manifest.json")), /hash or size mismatch/);
        const outside = await mkdtemp(join(tmpdir(), "moderation-fixture-outside-"));
        try {
            await writeFile(join(outside, "external.jpeg"), bytes);
            await rm(join(root, asset.file));
            await symlink(join(outside, "external.jpeg"), join(root, asset.file));
            await assert.rejects(loadFixtureManifest(join(root, "manifest.json")), /escapes/);
        } finally {
            await rm(outside, { recursive: true, force: true });
        }
    }));

test("manifest rejects filename traversal, remote publication links and invented reviewed-real labels", () =>
    withFixture(async (root) => {
        for (const mutate of [
            (value) => {
                value.assets[0].file = "../001.jpeg";
            },
            (value) => {
                value.corpus.cases[0].publication.link = "https://example.org/other.jpeg";
            },
            (value) => {
                value.corpus.cases[0].provenance = "reviewed-real";
                value.corpus.cases[0].independentlyReviewed = true;
            }
        ]) {
            const value = manifest();
            mutate(value);
            await writeFile(join(root, "manifest.json"), JSON.stringify(value));
            await assert.rejects(loadFixtureManifest(join(root, "manifest.json")));
        }
    }));

test("live settings need the explicit gate and only the official direct Google profile is accepted", () =>
    withFixture(async (root) => {
        const path = join(root, "manifest.json");
        await assert.rejects(fixtureEvaluationMain(["--manifest", path, "--max-requests", "1"]), /require --live/);
        const profilePath = join(root, "profile.json");
        for (const options of [
            { apiFormat: "google-decisions", apiUrl: "https://unofficial.example/decisions", inspectMedia: "true" },
            { apiFormat: "google-decisions", apiUrl: "https://generativelanguage.googleapis.com/v1beta/decisions", inspectMedia: "false" },
            {
                apiFormat: "google-decisions",
                apiUrl: "https://generativelanguage.googleapis.com/v1beta/decisions",
                inspectMedia: "true",
                fallbackModel: "other"
            }
        ]) {
            await writeFile(profilePath, JSON.stringify({ id: "fixture", apiKeyEnv: "UNUSED", options }));
            await assert.rejects(
                fixtureEvaluationMain([
                    "--manifest",
                    path,
                    "--live",
                    "--profile",
                    profilePath,
                    "--max-requests",
                    "1",
                    "--max-request-bytes",
                    "1000"
                ]),
                /Only direct official Google/
            );
        }
    }));
