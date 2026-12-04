import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateProfile } from "../scripts/moderation-evaluate.mjs";
import { withChallengeFixture } from "./challenge-fixture.js";

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));
vi.mock("@pkcprotocol/pkc-logger", () => ({ default: () => Object.assign(vi.fn(), { error: vi.fn(), trace: vi.fn() }) }));

const GOOGLE_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const JEV_URL = "https://api.typesafe.ai/v1/systemone";
const REVIEWER_URL = "https://api.example.com/v1/responses";
const MEDIA_URL = "https://cdn.example.com/upload.png";
const PRIVATE_PROMPT = "Synthetic private policy: review clear community-rule violations.";
const mediaBytes = "synthetic-private-image-bytes";
const asset = {
    type: "image",
    mimeType: "image/png",
    data: Buffer.from(mediaBytes).toString("base64"),
    sha256: createHash("sha256").update(mediaBytes).digest("hex"),
    byteLength: Buffer.byteLength(mediaBytes)
};
const profile = JSON.parse(await readFile(new URL("../evaluations/jev-google-decisions-media-profile.json", import.meta.url), "utf8"));
const profileOptions = validateProfile(profile, { GEMINI_API_KEY: "synthetic-google-key", JEV_API_KEY: "synthetic-jev-key" });
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const jev = (review = 0.01) =>
    json({
        model: "jev-1.13.0",
        answers: {
            decision: {
                type: "choice",
                choice: review > 0.5 ? "review" : "allow",
                confidence: Math.max(review, 1 - review),
                probabilities: { allow: 1 - review, review }
            }
        },
        usage: { input_tokens: 100, output_tokens: 5 }
    });
const google = ({ review = 0.01, hasMedia = false, assessable = 0.99 } = {}) =>
    json({
        answers: {
            decision: {
                type: "choice",
                choice: review > 0.5 ? "review" : "allow",
                probabilities: { allow: 1 - review, review },
                confidence: Math.max(review, 1 - review)
            },
            rule_0: { type: "noul", noul: review, confidence: Math.max(review, 1 - review) },
            ...(hasMedia ? { media_assessable: { type: "noul", noul: assessable, confidence: assessable } } : {})
        },
        usage: { total_input_tokens: 300, total_output_tokens: 0 }
    });
const textReviewer = () => json({ output_text: JSON.stringify({ verdict: "allow" }) });
const unavailable = (failure: string) => {
    if (failure === "network") throw new Error("synthetic-private-provider-details");
    return failure === "http" ? json({ error: "synthetic-private-provider-details" }, 503) : json({ answers: {} });
};

let root: string;
let fetchMock: ReturnType<typeof vi.fn>;
let requestCounter = 0;
beforeEach(async () => {
    vi.resetModules();
    loadMedia.mockReset().mockResolvedValue(asset);
    fetchMock = vi.fn().mockImplementation(async (url, init) => {
        if (url === JEV_URL) return jev();
        if (url === GOOGLE_URL) return google({ hasMedia: JSON.parse(init.body).input.length > 1 });
        throw new Error("Unexpected provider endpoint");
    });
    vi.stubGlobal("fetch", fetchMock);
    root = await mkdtemp(join(tmpdir(), "jev-google-routing-"));
});
afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
});

const run = async ({
    publication = {},
    options = {},
    branch = "allow",
    edit = false
}: {
    publication?: Record<string, unknown>;
    options?: Record<string, string>;
    branch?: "allow" | "review";
    edit?: boolean;
} = {}) => {
    const factory = withChallengeFixture((await import("../src/index.js")).default);
    return factory({}).getChallenge({
        challengeSettings: {
            pendingApproval: branch === "review",
            options: {
                ...profileOptions,
                prompt: PRIVATE_PROMPT,
                cachePath: "",
                auditLogPath: join(root, "audit.jsonl"),
                ...options,
                branch
            }
        },
        challengeIndex: branch === "review" ? 1 : 0,
        challengeRequestMessage: {
            challengeRequestId: new Uint8Array([4, 5, 6]),
            [edit ? "commentEdit" : "comment"]: {
                ...(edit ? { commentCid: "edited-comment" } : { title: "Synthetic discussion" }),
                content: `Synthetic publication ${++requestCounter}`,
                author: { address: "private-author-address", publicKey: "private-author-key" },
                signature: { publicKey: "private-signature-key", signature: "private-signature-value" },
                ...publication
            }
        },
        community: { address: "hybrid-tests.example", rules: ["No sexually explicit media or spam."] }
    } as unknown as GetChallengeArgs);
};
const routes = () => fetchMock.mock.calls.map(([url]) => url);
const audit = async () => JSON.parse((await readFile(join(root, "audit.jsonl"), "utf8")).trim());
const alternativeOptions = {
    apiUrl: REVIEWER_URL,
    apiFormat: "responses",
    model: "text-reviewer",
    apiKey: "synthetic-text-key",
    triageApiUrl: GOOGLE_URL,
    triageApiFormat: "google-decisions",
    triageModel: "gemini-decision-1",
    triageApiKey: "synthetic-google-key"
};

describe("Jev text triage with Google Decisions primary", () => {
    it("loads a non-secret hybrid evaluation profile through the evaluator's credential references", () => {
        expect(profile).toMatchObject({ apiKeyEnv: "GEMINI_API_KEY", jevApiKeyEnv: "JEV_API_KEY" });
        expect(profile.options).not.toHaveProperty("apiKey");
        expect(profile.options).not.toHaveProperty("jevApiKey");
        expect(profileOptions).toMatchObject({
            apiFormat: "google-decisions",
            model: "gemini-decision-1",
            inspectMedia: "true",
            jevMode: "triage",
            jevMaxReviewProbability: "0.05",
            googleMaxReviewProbability: "0.10"
        });
        expect(() => validateProfile(profile, {})).toThrow("Missing or invalid credential environment reference");
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("lets a confident text-only Jev approval skip Google without exposing author or signature identifiers", async () => {
        fetchMock.mockResolvedValue(jev(0.05));
        expect(await run()).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL]);
        expect(loadMedia).not.toHaveBeenCalled();
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.authorization).toBe("Bearer synthetic-jev-key");
        const body = JSON.parse(init.body);
        expect(body.state).toMatchObject({ trustedPolicy: PRIVATE_PROMPT, publication: { kind: "post" } });
        for (const secret of ["private-author-address", "private-author-key", "private-signature-key", "private-signature-value"]) {
            expect(init.body).not.toContain(secret);
        }
        expect(await audit()).toMatchObject({
            action: "approved",
            provider: { stage: "jev", model: "jev-1.13.0" },
            attempts: [{ stage: "jev", status: "ok", jevDecision: { reviewProbability: 0.05, wouldAutoAllow: true } }]
        });
    });

    it.each([0.051, 0.2, 0.9])("escalates text to Google when Jev review probability is %s", async (probability) => {
        fetchMock.mockResolvedValueOnce(jev(probability)).mockResolvedValueOnce(google());
        expect(await run()).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
        expect(loadMedia).not.toHaveBeenCalled();
        const [, init] = fetchMock.mock.calls[1];
        expect(init.headers["x-goog-api-key"]).toBe("synthetic-google-key");
        expect(init.headers.authorization).toBeUndefined();
        expect(JSON.parse(init.body).input).toHaveLength(1);
        expect(await audit()).toMatchObject({
            action: "approved",
            provider: { stage: "reviewer", apiFormat: "google-decisions", model: "gemini-decision-1" },
            attempts: [
                { stage: "jev", status: "ok", usage: { inputTokens: 100, outputTokens: 5 } },
                { stage: "reviewer", status: "ok", googleDecision: { outcome: "allow" }, usage: { inputTokens: 300 } }
            ]
        });
    });

    it.each(["http", "malformed", "network"])("continues to Google after a Jev %s failure", async (failure) => {
        fetchMock.mockImplementationOnce(async () => unavailable(failure)).mockResolvedValueOnce(google());
        expect(await run()).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
        expect(await audit()).toMatchObject({
            attempts: [
                { stage: "jev", status: "error" },
                { stage: "reviewer", status: "ok" }
            ]
        });
        expect(await readFile(join(root, "audit.jsonl"), "utf8")).not.toContain("synthetic-private-provider-details");
    });

    it.each([false, true])("applies the candidate Google 0.10 gate with media=%s", async (hasMedia) => {
        if (!hasMedia) fetchMock.mockResolvedValueOnce(jev(0.2));
        fetchMock.mockResolvedValueOnce(google({ review: 0.08, assessable: 0.92, hasMedia }));
        expect(await run({ publication: hasMedia ? { link: MEDIA_URL } : {} })).toEqual({ success: true });
        expect(routes()).toEqual(hasMedia ? [GOOGLE_URL] : [JEV_URL, GOOGLE_URL]);
        expect((await audit()).attempts.at(-1)).toMatchObject({
            googleDecision: { outcome: "allow", reviewProbability: 0.08, maxReviewProbability: 0.1 }
        });
    });

    it("posts an uncertain Google text result after Jev escalation", async () => {
        fetchMock.mockResolvedValueOnce(jev(0.2)).mockResolvedValueOnce(google({ review: 0.2 }));
        expect(await run()).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
        expect(await audit()).toMatchObject({ action: "approved", attempts: [{}, { googleDecision: { outcome: "uncertain" } }] });
    });

    it.each([0.6, 0.99])("holds a Google text result at review probability %s after Jev escalation", async (review) => {
        fetchMock.mockResolvedValueOnce(jev(0.2)).mockResolvedValueOnce(google({ review }));
        expect(await run({ branch: "review" })).toMatchObject({ success: true, commentUpdate: { reason: expect.any(String) } });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
        expect(await audit()).toMatchObject({ action: "queued_for_review" });
    });

    it.each(["allow", "review"] as const)("fails closed on the %s branch after both text providers fail", async (branch) => {
        fetchMock.mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({}, 503));
        const result = await run({ branch });
        expect(result).toMatchObject(
            branch === "review"
                ? { success: true, commentUpdate: { reason: expect.stringContaining("temporarily unavailable") } }
                : { success: false }
        );
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
    });

    it.each(["http", "malformed", "network"])("rejects a content edit after a Google text %s failure", async (failure) => {
        fetchMock.mockResolvedValueOnce(jev(0.2)).mockImplementationOnce(async () => unavailable(failure));
        const result = await run({ edit: true, branch: "review" });
        expect(result.success).toBe(false);
        expect(result).not.toHaveProperty("commentUpdate");
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
    });

    it("can disable Jev and use Google directly for text without requesting its credential", async () => {
        expect(await run({ options: { jevMode: "off", jevApiKey: "" } })).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL]);
    });
});

describe("hybrid media routing through the challenge entry point", () => {
    it.each([
        { name: "primary link", publication: { link: MEDIA_URL } },
        { name: "reply content", publication: { parentCid: "thread", content: `See ${MEDIA_URL}` } },
        { name: "gallery-only reply", publication: { parentCid: "thread", gallery: [{ url: MEDIA_URL, htmlTagName: "a" }] } },
        { name: "content edit", publication: { content: `Updated ${MEDIA_URL}` }, edit: true }
    ])("sends $name bytes directly to Google, skipping Jev", async ({ publication, edit }) => {
        expect(await run({ publication, edit })).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL]);
        expect(loadMedia).toHaveBeenCalledWith(MEDIA_URL, expect.objectContaining({ maxBytes: 15 * 1024 * 1024 }));
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.input[1]).toEqual({ type: "image", mime_type: "image/png", data: asset.data });
        expect(body.questions.media_assessable.type).toBe("noul");
        expect(await audit()).toMatchObject({
            provider: { stage: "reviewer", apiFormat: "google-decisions" },
            attempts: [{ stage: "reviewer", googleDecision: { outcome: "allow", mediaAssessableProbability: 0.99 } }],
            media: [{ sha256: asset.sha256, byteLength: asset.byteLength }]
        });
        const auditText = await readFile(join(root, "audit.jsonl"), "utf8");
        for (const secret of [asset.data, PRIVATE_PROMPT, "synthetic-google-key", "synthetic-jev-key"]) {
            expect(auditText).not.toContain(secret);
        }
    });

    it.each([
        { outcome: "violation", review: 0.99, assessable: 0.99 },
        { outcome: "violation", review: 0.6, assessable: 0.99 },
        { outcome: "unassessable", review: 0.01, assessable: 0.5 }
    ])("holds $outcome media at review probability $review without consulting Jev", async ({ outcome, review, assessable }) => {
        fetchMock.mockResolvedValue(google({ review, assessable, hasMedia: true }));
        expect(await run({ branch: "review", publication: { link: MEDIA_URL } })).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.any(String) }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
        expect(await audit()).toMatchObject({ action: "queued_for_review", attempts: [{ googleDecision: { outcome } }] });
    });

    it.each([
        { name: "an attached YouTube link", publication: { link: "https://www.youtube.com/watch?v=synthetic" } },
        {
            name: "a BitChute link in a reply",
            publication: { parentCid: "thread", content: "it's over.\nhttps://www.bitchute.com/video/synthetic" }
        },
        { name: "an article link in a reply", publication: { parentCid: "thread", content: "Source: https://example.com/article" } }
    ])("moderates $name as text without downloading it", async ({ publication }) => {
        expect(await run({ publication })).toEqual({ success: true });
        expect(loadMedia).not.toHaveBeenCalled();
        expect(routes()).toEqual([JEV_URL]);
    });

    it.each([
        { name: "attached HTML page", publication: { link: "https://example.com/article" }, retrievals: 0 },
        { name: "crosspost", publication: { crosspost: { commentCid: "original" } }, retrievals: 0 },
        { name: "malformed gallery", publication: { gallery: [{ url: MEDIA_URL }, {}] }, retrievals: 0 }
    ])("holds an unsupported $name before Jev or Google can approve its text", async ({ publication, retrievals }) => {
        loadMedia.mockRejectedValue(new Error("synthetic-private-retrieval-details"));
        const result = await run({ branch: "review", publication });
        expect(result).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("could not be inspected") } });
        expect(loadMedia).toHaveBeenCalledTimes(retrievals);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(await audit()).toMatchObject({ action: "queued_for_review", rule: "media-inspection-unavailable" });
        expect(await readFile(join(root, "audit.jsonl"), "utf8")).not.toContain("synthetic-private-retrieval-details");
    });

    it.each(["http", "malformed", "network"])("holds a Google media %s failure without falling back to Jev", async (failure) => {
        fetchMock.mockImplementation(async () => unavailable(failure));
        expect(await run({ branch: "review", publication: { link: MEDIA_URL } })).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("temporarily unavailable") }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it.each(["violation", "provider-failure", "retrieval-failure"])(
        "rejects an edit with media %s instead of queuing it",
        async (failure) => {
            if (failure === "retrieval-failure") loadMedia.mockRejectedValue(new Error("unavailable"));
            fetchMock.mockResolvedValue(failure === "provider-failure" ? json({}, 503) : google({ review: 0.99, hasMedia: true }));
            const result = await run({ edit: true, branch: "review", publication: { content: `Updated ${MEDIA_URL}` } });
            expect(result.success).toBe(false);
            expect(result).not.toHaveProperty("commentUpdate");
            expect(routes()).toEqual(failure === "retrieval-failure" ? [] : [GOOGLE_URL]);
        }
    );
});

describe("alternative Jev / Google triage / text reviewer topology", () => {
    it("allows text-only Google review to escalate to the configured text reviewer", async () => {
        fetchMock
            .mockResolvedValueOnce(jev(0.2))
            .mockResolvedValueOnce(google({ review: 0.99 }))
            .mockResolvedValueOnce(textReviewer());
        expect(await run({ options: alternativeOptions })).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL, REVIEWER_URL]);
    });

    it("escalates an uncertain text-only Google triage allow to the configured text reviewer", async () => {
        fetchMock
            .mockResolvedValueOnce(jev(0.2))
            .mockResolvedValueOnce(google({ review: 0.2 }))
            .mockResolvedValueOnce(textReviewer());
        expect(await run({ options: alternativeOptions })).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL, REVIEWER_URL]);
    });

    it("accepts a confident text-only Google triage allow without the text reviewer", async () => {
        fetchMock.mockResolvedValueOnce(jev(0.2)).mockResolvedValueOnce(google({ review: 0.01 }));
        expect(await run({ options: alternativeOptions })).toEqual({ success: true });
        expect(routes()).toEqual([JEV_URL, GOOGLE_URL]);
    });

    it.each(["violation", "provider-failure"])("keeps media %s at Google without a text reviewer override", async (failure) => {
        fetchMock.mockResolvedValue(failure === "provider-failure" ? json({}, 503) : google({ review: 0.99, hasMedia: true }));
        expect(await run({ branch: "review", options: alternativeOptions, publication: { link: MEDIA_URL } })).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.any(String) }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
        expect(await audit()).toMatchObject({ attempts: [{ stage: "triage" }] });
    });
});

describe("Luna second opinions on still images", () => {
    const endpoint = "https://api.openai.com/v1/responses";
    const options = {
        lunaStillImageReview: "true",
        triageApiUrl: endpoint,
        triageApiFormat: "responses",
        triageModel: "gpt-6-luna",
        triageApiKey: "fixture-luna-key"
    };
    const publication = { link: MEDIA_URL };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kXxkAAAAASUVORK5CYII=";
    const reply = (text: string, status = "completed") =>
        json({
            model: "gpt-6-luna",
            status,
            output: [
                {
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [{ type: "output_text", text: JSON.stringify({ decision: text }) }]
                }
            ]
        });
    beforeEach(() => loadMedia.mockResolvedValue({ ...asset, data: png }));
    it("posts uncertain media without asking Luna", async () => {
        fetchMock.mockResolvedValueOnce(google({ hasMedia: true, review: 0.2 }));
        expect(await run({ options, publication })).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL]);
    });
    it.each([0.6, 0.8])("passes actual bytes to Luna after a likely but unconfirmed Google violation (%s)", async (review) => {
        fetchMock.mockResolvedValueOnce(google({ hasMedia: true, review })).mockResolvedValueOnce(reply("ALLOW"));
        expect(await run({ options, publication })).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL, endpoint]);
        expect(JSON.parse(fetchMock.mock.calls[1][1].body).input[1].content[1]).toEqual({
            type: "input_image",
            detail: "high",
            image_url: "data:image/png;base64," + png
        });
    });
    it.each(["uncertain", "invalid", "refusal", "incomplete", "network", "array-like content"])(
        "keeps review when Luna is %s",
        async (mode) => {
            fetchMock.mockResolvedValueOnce(google({ hasMedia: true, review: 0.2, assessable: 0.4 }));
            if (mode === "network") fetchMock.mockRejectedValueOnce(Error("offline"));
            else if (mode === "array-like content")
                fetchMock.mockResolvedValueOnce(
                    json({
                        model: "gpt-6-luna",
                        status: "completed",
                        output: [
                            {
                                type: "message",
                                role: "assistant",
                                status: "completed",
                                content: { length: 1, 0: { type: "output_text", text: JSON.stringify({ decision: "ALLOW" }) } }
                            }
                        ]
                    })
                );
            else
                fetchMock.mockResolvedValueOnce(
                    mode === "refusal"
                        ? json({ status: "completed", output: [] })
                        : reply(
                              mode === "incomplete" ? "ALLOW" : mode === "uncertain" ? "REVIEW" : "maybe",
                              mode === "incomplete" ? "incomplete" : "completed"
                          )
                );
            expect(await run({ options, publication, branch: "review" })).toMatchObject({
                success: true,
                commentUpdate: { reason: expect.any(String) }
            });
            expect(routes()).toEqual([GOOGLE_URL, endpoint]);
        }
    );
    it.each([
        "clear violation",
        "low assessability with clear violation",
        "safety block",
        "allow",
        "video",
        "animated PNG",
        "mixed gallery"
    ])("skips Luna on %s", async (mode) => {
        if (mode === "video") loadMedia.mockResolvedValue({ ...asset, type: "video", mimeType: "video/mp4" });
        if (mode === "animated PNG")
            loadMedia.mockResolvedValue({
                ...asset,
                data: Buffer.concat([
                    Buffer.from(png, "base64").subarray(0, 33),
                    Buffer.from([0, 0, 0, 8]),
                    Buffer.from("acTL"),
                    Buffer.alloc(12),
                    Buffer.from(png, "base64").subarray(33)
                ]).toString("base64")
            });
        if (mode === "mixed gallery")
            loadMedia
                .mockResolvedValueOnce({ ...asset, data: png })
                .mockResolvedValueOnce({ ...asset, type: "audio", mimeType: "audio/mpeg" });
        fetchMock.mockResolvedValueOnce(
            mode === "safety block"
                ? json({ error: { code: "image_safety" } }, 400)
                : google({
                      hasMedia: true,
                      review: mode.includes("violation") ? 0.99 : mode === "allow" ? 0.01 : 0.5,
                      assessable: mode.startsWith("low") ? 0.1 : 0.99
                  })
        );
        const pub = mode === "mixed gallery" ? { ...publication, gallery: [{ url: "https://cdn.example.com/other" }] } : publication;
        await run({ options, publication: pub });
        expect(routes()).toEqual([GOOGLE_URL]);
    });
});
