import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { createFixtureRequest, fixtureEvaluationMain, loadFixtureManifest } from "../scripts/moderation-fixture-evaluate.mjs";
import { fixtureOrigin, generateFixtures, generatorMain } from "../scripts/moderation-generate-fixtures.mjs";

const { spawnSync } = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync }));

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
        const { fixtures, manifestSha256 } = await loadFixtureManifest(join(root, "manifest.json"));
        assert.equal(manifestSha256, createHash("sha256").update(JSON.stringify(manifest())).digest("hex"));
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
        // A sparse file past readFile's 2 GiB limit fails the size check after a bounded read.
        await writeFile(join(root, asset.file), bytes);
        const handle = await open(join(root, asset.file), "r+");
        await handle.truncate(3 * 1024 ** 3).finally(() => handle.close());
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

test("fixture generation needs complete artwork provenance and explicit option values before creating output", async () => {
    const root = await mkdtemp(join(tmpdir(), "moderation-fixture-generate-"));
    try {
        const output = join(root, "out");
        for (const artwork of [
            { adultSource: "https://example.org/art" },
            { adultLicense: "CC0" },
            { adultImage: join(root, "art.png"), adultSource: "https://example.org/art" }
        ])
            await assert.rejects(generateFixtures(output, artwork), /requires its explicit local image, source URL and license/);
        for (const args of [["--output", "--voice"], ["--output", "--voice", "Alex"], ["--voice"]])
            await assert.rejects(generatorMain(args), /Unknown or missing fixture option/);
        await assert.rejects(generatorMain(["--voice", "./--output"]), /explicit --output directory is required/);
        assert.equal(existsSync(output), false);
        assert.equal(spawnSync.mock.calls.length, 0);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a failed fixture run removes only its own partial output and can be rerun", async () => {
    const root = await mkdtemp(join(tmpdir(), "moderation-fixture-generate-"));
    const output = join(root, "out");
    let partialAssets: string[] = [];
    const fakeTools = (failSale: boolean) => (binary: string, args: string[]) => {
        if (binary === "say" && failSale && args.at(-1)?.startsWith("I am selling")) {
            partialAssets = existsSync(output) ? readdirSync(output) : [];
            return { status: 1, stdout: "" };
        }
        if (binary === "ffprobe") return { status: 0, stdout: JSON.stringify({ format: { duration: "2" } }) };
        writeFileSync(binary === "say" ? args[args.indexOf("-o") + 1] : args.at(-1)!, "synthetic");
        return { status: 0, stdout: "" };
    };
    try {
        spawnSync.mockImplementation(fakeTools(true));
        await assert.rejects(generateFixtures(output), /Fixture command failed: say/);
        assert.deepEqual(partialAssets, ["001.mp3"]);
        assert.equal(existsSync(output), false);

        spawnSync.mockImplementation(fakeTools(false));
        const result = await generateFixtures(output);
        assert.equal(result.assets, 8);
        assert.equal(JSON.parse(await readFile(join(output, "manifest.json"), "utf8")).assets.length, 8);
        assert.equal((await readdir(output)).length, 9);
        await assert.rejects(generateFixtures(output), { code: "EEXIST" });
        assert.equal(existsSync(join(output, "manifest.json")), true);
    } finally {
        spawnSync.mockReset();
        await rm(root, { recursive: true, force: true });
    }
});
