import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comparePredictions, liveEvaluation } from "../scripts/moderation-evaluate.mjs";
import { loggerMock as logger, withChallengeFixture } from "./challenge-fixture.js";

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));

const codes = ["safety", "prohibited_content", "blocklist", "image_safety", "content_blocked"];
const bytes = "private-media-bytes";
const asset = {
    type: "image",
    mimeType: "image/png",
    data: Buffer.from(bytes).toString("base64"),
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex")
};
const safetyResponse = (code = "safety", status = 400) =>
    Response.json({ error: { code, message: "private-provider-message", details: "private-provider-details" } }, { status });
let root: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    loadMedia.mockResolvedValue(asset);
    fetchMock = vi.fn().mockImplementation(() => safetyResponse());
    vi.stubGlobal("fetch", fetchMock);
    root = await mkdtemp(join(tmpdir(), "google-input-safety-"));
});
afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
});

const run = async (
    { branch = "review", options = {}, edit = false } = {} as {
        branch?: "allow" | "review";
        options?: Record<string, string>;
        edit?: boolean;
    }
) => {
    const factory = withChallengeFixture((await import("../src/index.js")).default);
    return factory({}).getChallenge({
        challengeSettings: {
            pendingApproval: branch === "review",
            options: {
                apiFormat: "google-decisions",
                apiKey: "private-google-key",
                inspectMedia: "true",
                cachePath: "",
                auditLogPath: join(root, "audit.jsonl"),
                ...options,
                branch
            }
        },
        challengeIndex: 0,
        challengeRequestMessage: edit
            ? { commentEdit: { commentCid: "edited", content: "https://cdn.example/media.png" } }
            : { comment: { title: "Media attachment", link: "https://cdn.example/media.png" } },
        community: { address: "board.example", rules: ["No sexually explicit media."] }
    } as unknown as GetChallengeArgs);
};
const auditEntries = async () =>
    (await readFile(join(root, "audit.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));

describe("Google input safety blocks", () => {
    it.each(codes)("queues documented %s blocks with a truthful reason and private-safe evidence", async (code) => {
        fetchMock.mockImplementation(() => safetyResponse(code));
        const result = await run();
        expect(result).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("Google Decisions provider blocked") }
        });
        const [entry] = await auditEntries();
        expect(entry).toMatchObject({
            source: "provider",
            action: "queued_for_review",
            providerInputSafetyBlock: code,
            verdict: { verdict: "review", matchedRuleIndexes: [] },
            attempts: [{ status: "blocked", httpStatus: 400, errorKind: "input-safety", providerInputSafetyBlock: code }]
        });
        expect(entry.attempts[0]).not.toHaveProperty("verdict");
        expect(entry.attempts[0]).not.toHaveProperty("googleDecision");
        const evidence = JSON.stringify([
            result,
            entry,
            logger.mock.calls,
            logger.error.mock.calls,
            logger.trace.mock.calls,
            logger.child.mock.calls
        ]);
        for (const privateValue of ["private-google-key", "private-provider-message", "private-provider-details", asset.data, "NSFW"])
            expect(evidence).not.toContain(privateValue);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("rejects the allow branch and content edits without claiming a rule violation", async () => {
        expect(await run({ branch: "allow" })).toMatchObject({
            success: false,
            error: expect.stringContaining("Google Decisions provider blocked")
        });
        const edit = await run({ edit: true });
        expect(edit).toMatchObject({ success: false, error: expect.stringContaining("Google Decisions provider blocked") });
        expect(edit).not.toHaveProperty("commentUpdate");
    });

    it.each([
        ["unknown code", { error: { code: "invalid_argument", message: "safety" } }, 400],
        ["wrong field", { error: { type: "safety" } }, 400],
        ["wrong case", { error: { code: "SAFETY" } }, 400],
        ["wrong type", { error: { code: ["safety"] } }, 400],
        ["wrong envelope", { code: "safety" }, 400],
        ["outage", { error: { code: "safety" } }, 503],
        ["throttle", { error: { code: "safety" } }, 429],
        ["not an input error", { error: { code: "safety" } }, 403],
        ["malformed success", { error: { code: "safety" } }, 200]
    ])("keeps %s generic and unavailable", async (_name, body, status) => {
        fetchMock.mockImplementation(() => Response.json(body, { status }));
        const result = await run();
        expect(result).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("temporarily unavailable") } });
        const [entry] = await auditEntries();
        expect(entry.action).toBe("moderation_error");
        expect(entry).not.toHaveProperty("providerInputSafetyBlock");
        expect(entry.attempts[0].status).toBe("error");
    });

    it("keeps malformed error JSON generic", async () => {
        fetchMock.mockImplementation(() => new Response('{"error":{"code":"safety"}', { status: 400 }));
        expect(await run()).toHaveProperty("commentUpdate.reason", expect.stringContaining("temporarily unavailable"));
        expect((await auditEntries())[0].action).toBe("moderation_error");
    });

    it("does not treat another provider's identically named error as a Google input safety block", async () => {
        const result = await run({
            options: {
                inspectMedia: "false",
                apiFormat: "responses",
                apiUrl: "https://provider.example/v1/responses",
                model: "model"
            }
        });
        expect(result).toHaveProperty("commentUpdate.reason", expect.stringContaining("temporarily unavailable"));
        const [entry] = await auditEntries();
        expect(entry.action).toBe("moderation_error");
        expect(entry.attempts[0]).not.toHaveProperty("providerInputSafetyBlock");
    });

    it("lets the reviewer decide after a Google text triage safety block", async () => {
        fetchMock.mockImplementation(async (url) =>
            url === "https://api.openai.com/v1/responses"
                ? new Response(JSON.stringify({ output_text: JSON.stringify({ verdict: "allow" }) }))
                : new Response(JSON.stringify({ error: { code: "prohibited_content" } }), { status: 400 })
        );
        const result = await run({
            options: {
                inspectMedia: "false",
                apiFormat: "responses",
                apiUrl: "https://api.openai.com/v1/responses",
                model: "reviewer",
                fallbackModel: "fallback",
                triageApiFormat: "google-decisions",
                triageModel: "gemini-decision-1",
                triageApiKey: "private-triage-key"
            }
        });
        // The review branch does not take a post the reviewer allowed.
        expect(result.success).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(loadMedia).not.toHaveBeenCalled();
    });

    it("reuses a safety hold in memory without writing it as a disk-cached classification", async () => {
        const options = { cachePath: join(root, "cache.json") };
        expect(await run({ options })).toHaveProperty("commentUpdate.reason", expect.stringContaining("Google Decisions provider blocked"));
        expect(await run({ options })).toHaveProperty("commentUpdate.reason", expect.stringContaining("Google Decisions provider blocked"));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await expect(readFile(options.cachePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("reports real and memory-reused input safety holds separately from outages and classification", async () => {
        const { default: factory } = await import("../src/index.js");
        const report = await liveEvaluation(
            {
                version: 1,
                cases: ["blocked", "cached"].map((id) => ({
                    id,
                    provenance: "synthetic",
                    rationale: "Controlled provider input block.",
                    expected: "review",
                    rules: ["No sexually explicit media."],
                    publication: { kind: "post", title: "Media attachment", link: "https://cdn.example/media.png" }
                }))
            },
            { id: "google-safety", apiKeyEnv: "GOOGLE_KEY", options: { apiFormat: "google-decisions", inspectMedia: "true" } },
            { maxRequests: 2, maxRequestBytes: 64_000, factory, fetchImpl: fetchMock, env: { GOOGLE_KEY: "private-google-key" } }
        );
        expect(report.predictions).toMatchObject([
            {
                verdict: "review",
                providerInputSafetyBlocked: true,
                providerInputSafetyBlocks: 1,
                providerErrors: 0,
                providerFailure: false,
                classifierVerdict: null,
                modelEvaluated: false
            },
            {
                verdict: "review",
                providerInputSafetyBlocked: true,
                providerInputSafetyBlocks: 0,
                providerRequests: 0,
                memoryCacheHit: true,
                classifierVerdict: null,
                modelEvaluated: false
            }
        ]);
        expect(report.comparison).toMatchObject({
            routing: { correct: 2, errors: 0 },
            classifier: { evaluatedResponses: 0, confidentDecisions: 0 },
            providerInputSafetyBlockedCases: 2,
            providerInputSafetyBlocks: 1,
            providerFailureCases: 0,
            providerErrors: 0
        });
        expect(report.usage.providers[0]).toMatchObject({ requests: 1, errors: 0, inputSafetyBlocks: 1, unknownCostRequests: 1 });
        expect(JSON.stringify(report)).not.toContain("private-");
    });

    it("excludes saved input holds from classification even when a saved label claims a model verdict", () => {
        const corpus = {
            version: 1,
            cases: [
                {
                    id: "blocked",
                    provenance: "synthetic",
                    rationale: "Input block is an operational hold.",
                    expected: "review",
                    rules: [],
                    publication: { kind: "post", content: "test" }
                }
            ]
        };
        const prediction = {
            id: "blocked",
            verdict: "review",
            providerInputSafetyBlocked: true,
            providerInputSafetyBlocks: 1,
            classifierVerdict: "review",
            modelEvaluated: true
        };
        expect(comparePredictions(corpus, [prediction])).toMatchObject({
            classifier: { evaluatedResponses: 0, confidentDecisions: 0, correct: 0 },
            providerInputSafetyBlockedCases: 1,
            providerInputSafetyBlocks: 1
        });
        expect(() => comparePredictions(corpus, [{ ...prediction, providerInputSafetyBlocked: "yes" }])).toThrow(/evidence/);
        expect(() => comparePredictions(corpus, [{ ...prediction, providerInputSafetyBlocks: -1 }])).toThrow(/block count/);
    });
});
