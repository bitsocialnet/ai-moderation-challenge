import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProviderUsage } from "../src/provider-usage.js";
import { withChallengeFixture } from "./challenge-fixture.js";

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));

const endpoint = "https://generativelanguage.googleapis.com/v1beta/decisions";
const link = "https://cdn.example.com/upload.png";
const linkVariant = (name: string) => `https://cdn.example.com/${name}.png`;
const asset = (text = "private-image-bytes") => ({
    type: "image",
    mimeType: "image/png",
    data: Buffer.from(text).toString("base64"),
    sha256: createHash("sha256").update(text).digest("hex"),
    byteLength: Buffer.byteLength(text)
});
const response = (review = 0.01, media = true) =>
    new Response(
        JSON.stringify({
            answers: {
                decision: {
                    type: "choice",
                    choice: review > 0.5 ? "review" : "allow",
                    probabilities: { allow: 1 - review, review },
                    confidence: Math.max(review, 1 - review)
                },
                rule_0: { type: "noul", noul: review, confidence: Math.max(review, 1 - review) },
                ...(media ? { media_assessable: { type: "noul", noul: 0.99, confidence: 0.99 } } : {})
            },
            usage: { total_input_tokens: 4321, total_output_tokens: 0 }
        }),
        { headers: { "content-type": "application/json" } }
    );

let root: string;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
    vi.resetModules();
    loadMedia.mockReset().mockResolvedValue(asset());
    fetchMock = vi.fn().mockImplementation(async () => response());
    vi.stubGlobal("fetch", fetchMock);
    root = await mkdtemp(join(tmpdir(), "google-media-challenge-"));
});
afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
});

const run = async ({
    publication = { link },
    options = {},
    branch = "allow",
    edit = false,
    pendingApproval
}: {
    publication?: Record<string, unknown>;
    options?: Record<string, string>;
    branch?: "allow" | "review";
    edit?: boolean;
    pendingApproval?: boolean;
} = {}) => {
    const factory = withChallengeFixture((await import("../src/index.js")).default);
    return factory({}).getChallenge({
        challengeSettings: {
            pendingApproval: pendingApproval ?? branch === "review",
            options: {
                apiFormat: "google-decisions",
                apiKey: "google-private-key",
                inspectMedia: "true",
                cachePath: "",
                auditLogPath: join(root, "audit.jsonl"),
                ...options,
                branch
            }
        },
        challengeIndex: 0,
        challengeRequestMessage: edit
            ? { commentEdit: { commentCid: "edited", ...publication } }
            : { comment: { title: "Example", ...publication } },
        community: { address: "board.example", rules: ["No sexually explicit media."] }
    } as unknown as GetChallengeArgs);
};

describe("Google Decisions media challenge", () => {
    it("defaults a selected Google provider to its endpoint/model and sends media using x-goog-api-key", async () => {
        expect(await run()).toEqual({ success: true });
        expect(loadMedia).toHaveBeenCalledWith(link, expect.objectContaining({ maxBytes: 15 * 1024 * 1024 }));
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(endpoint);
        expect(init.headers["x-goog-api-key"]).toBe("google-private-key");
        expect(init.headers.authorization).toBeUndefined();
        expect(init.redirect).toBe("error");
        const body = JSON.parse(init.body);
        expect(body.model).toBe("gemini-decision-1");
        expect(body.input[1]).toEqual({ type: "image", mime_type: "image/png", data: asset().data });
        expect(body.input[0].text).not.toContain(asset().data);
    });

    it("leaves fetching disabled unless explicitly enabled", async () => {
        fetchMock.mockImplementation(async () => response(0.01, false));
        expect(await run({ options: { inspectMedia: "false" } })).toEqual({ success: true });
        expect(loadMedia).not.toHaveBeenCalled();
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).input).toHaveLength(1);
    });

    it.each([
        ["https://api.openai.com/v1/responses", "gpt-5.4-nano"],
        ["https://api.openai.com/v1/responses/", " gpt-5.4-nano "]
    ])("maps materialized UI provider defaults to Google: %j", async (apiUrl, model) => {
        expect(await run({ options: { apiUrl, model } })).toEqual({ success: true });
        expect(fetchMock.mock.calls[0][0]).toBe(endpoint);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("gemini-decision-1");
    });

    it.each([
        "https://api.x.ai/v1/chat/completions",
        endpoint + "?key=retained",
        "https://user:password@generativelanguage.googleapis.com/v1beta/decisions"
    ])("rejects a nonofficial Google endpoint before sending credentials: %s", async (apiUrl) => {
        expect(await run({ options: { apiUrl } })).toMatchObject({
            success: false,
            error: expect.stringContaining("official Decisions endpoint")
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(loadMedia).not.toHaveBeenCalled();
    });

    it.each(["true", "false"])("rejects Google review settings without pending approval, inspectMedia=%s", async (inspectMedia) => {
        expect(await run({ branch: "review", pendingApproval: false, options: { inspectMedia } })).toEqual({
            success: false,
            error: "Google/media review branch requires pendingApproval: true"
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(loadMedia).not.toHaveBeenCalled();
    });

    it("does not add raw gallery metadata to the legacy text-only payload", async () => {
        fetchMock.mockImplementation(async () => response(0.01, false));
        expect(
            await run({ options: { inspectMedia: "false" }, publication: { gallery: [{ url: link, title: "private gallery title" }] } })
        ).toEqual({ success: true });
        const payload = JSON.parse(JSON.parse(fetchMock.mock.calls[0][1].body).input[0].text);
        expect(payload.publication).not.toHaveProperty("gallery");
        expect(loadMedia).not.toHaveBeenCalled();
    });

    it("holds crosspost-only publications because their original media is unavailable", async () => {
        expect(await run({ branch: "review", publication: { crosspost: { commentCid: "original" } } })).toHaveProperty(
            "commentUpdate.reason",
            expect.stringContaining("could not be inspected")
        );
        expect(fetchMock).not.toHaveBeenCalled();
        expect(loadMedia).not.toHaveBeenCalled();
    });

    it("bounds concurrent media requests through provider completion and releases slots on failure", async () => {
        const release: Array<() => void> = [];
        fetchMock.mockImplementation(
            () => new Promise((_resolve, reject) => release.push(() => reject(new Error("provider unavailable"))))
        );
        const active = Array.from({ length: 4 }, (_, i) => run({ publication: { link: linkVariant(String(i)) } }));
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
        const busy = await run({ branch: "review", publication: { link: linkVariant("busy") } });
        expect(busy).toHaveProperty("commentUpdate.reason", expect.stringContaining("temporarily unavailable"));
        expect(loadMedia).toHaveBeenCalledTimes(4);
        release.forEach((finish) => finish());
        expect((await Promise.all(active)).every((result) => result.success === false)).toBe(true);
        fetchMock.mockImplementation(async () => response());
        expect(await run({ publication: { link: linkVariant("after") } })).toEqual({ success: true });
        expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it("inspects gallery-only replies without trusting HTML tags or URL extensions", async () => {
        expect(
            await run({ publication: { parentCid: "thread", gallery: [{ url: link, htmlTagName: "a" }, { url: linkVariant("second") }] } })
        ).toEqual({ success: true });
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).input).toHaveLength(3);
    });

    it("lets uncertain media decisions post on the allow branch", async () => {
        fetchMock.mockImplementation(async () => response(0.2));
        expect(await run()).toEqual({ success: true });
    });

    it("rejects the allow branch for likely media violations", async () => {
        fetchMock.mockImplementation(async () => response(0.6));
        expect(await run()).toMatchObject({ success: false, error: expect.stringContaining("appears to violate") });
    });

    it("rejects content edits introducing rule-breaking media rather than queuing edits", async () => {
        fetchMock.mockImplementation(async () => response(0.99));
        const result = await run({ edit: true, branch: "review", publication: { content: link } });
        expect(result.success).toBe(false);
        expect(result).not.toHaveProperty("commentUpdate");
        expect(loadMedia).toHaveBeenCalledTimes(1);
    });

    it("holds unreadable URLs without a provider call or a fabricated NSFW reason", async () => {
        loadMedia.mockRejectedValue(new Error("unsafe remote details"));
        const result = await run({ branch: "review" });
        expect(result).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("could not be inspected") } });
        expect(fetchMock).not.toHaveBeenCalled();
        const audit = JSON.parse((await readFile(join(root, "audit.jsonl"), "utf8")).trim());
        expect(audit.rule).toBe("media-inspection-unavailable");
        expect(JSON.stringify(audit)).not.toContain("unsafe remote details");
    });

    const loadError = (message: string, unavailable: boolean) => Object.assign(new Error(message), { name: "MediaLoadError", unavailable });
    const audit = async () => JSON.parse((await readFile(join(root, "audit.jsonl"), "utf8")).trim().split("\n").at(-1)!);

    it("retries a failed download once and still inspects the file", async () => {
        loadMedia.mockRejectedValueOnce(loadError("Media download timed out", true));
        fetchMock.mockImplementation(async () => response(0.99));
        expect(await run({ branch: "review" })).toHaveProperty("commentUpdate.reason", expect.stringContaining("appears to violate"));
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(await audit()).not.toHaveProperty("uninspectedMedia");
    });

    it("posts when the file cannot be downloaded and the rest of the post is fine", async () => {
        loadMedia.mockRejectedValue(loadError("Media download timed out", true));
        fetchMock.mockImplementation(async () => response(0.01, false));
        expect(await run()).toEqual({ success: true });
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(await audit()).toMatchObject({
            action: "approved",
            media: [],
            uninspectedMedia: ["cdn.example.com: media download timed out"]
        });
    });

    it("still judges the text and the files that did download", async () => {
        loadMedia.mockImplementation(async (url: string) => {
            if (url === link) throw loadError("Media server returned an unsuccessful response", true);
            return asset();
        });
        fetchMock.mockImplementation(async () => response(0.99));
        const gallery = [{ url: link }, { url: linkVariant("second") }];
        expect(await run({ branch: "review", publication: { gallery } })).toHaveProperty(
            "commentUpdate.reason",
            expect.stringContaining("appears to violate")
        );
        expect(await audit()).toMatchObject({ media: [{ mimeType: "image/png" }], uninspectedMedia: [expect.any(String)] });
    });

    it("holds a gallery when time runs out before every file was tried", async () => {
        const now = vi.spyOn(Date, "now");
        let clock = 1_800_000_000_000;
        now.mockImplementation(() => clock);
        loadMedia.mockImplementation(async () => {
            clock += 10_000;
            throw loadError("Media download timed out", true);
        });
        const gallery = [{ url: link }, { url: linkVariant("second") }, { url: linkVariant("third") }];
        const result = await run({ branch: "review", publication: { gallery } });
        now.mockRestore();
        expect(result).toHaveProperty("commentUpdate.reason", expect.stringContaining("over the size or time limit"));
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still rejects an edit whose media cannot be downloaded", async () => {
        loadMedia.mockRejectedValue(loadError("Media download timed out", true));
        expect(await run({ edit: true, branch: "review", publication: { content: link } })).toMatchObject({ success: false });
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("names the host and the loader's own failure in the hold reason, but never other error text", async () => {
        loadMedia.mockRejectedValueOnce(loadError("Media content type is unsupported", false));
        expect(await run({ branch: "review" })).toHaveProperty(
            "commentUpdate.reason",
            expect.stringContaining(
                "because the linked media could not be inspected (cdn.example.com: media content type is unsupported), so manual review is required"
            )
        );
        loadMedia.mockRejectedValueOnce(new Error("unsafe remote details"));
        const result = await run({ branch: "review", publication: { link: linkVariant("other") } });
        expect(result).toHaveProperty("commentUpdate.reason", expect.stringContaining("cdn.example.com: media download failed"));
        expect(JSON.stringify(result)).not.toContain("unsafe remote details");
    });

    it("inspects the attached image but not a BitChute link in the reply text", async () => {
        expect(
            await run({ publication: { parentCid: "thread", link, content: "it's over.\nhttps://www.bitchute.com/video/pZTx0THcjsRT" } })
        ).toEqual({ success: true });
        expect(loadMedia).toHaveBeenCalledTimes(1);
        expect(loadMedia).toHaveBeenCalledWith(link, expect.anything());
    });

    it("holds an attached web page without downloading it and says why", async () => {
        const result = await run({ branch: "review", publication: { link: "https://news.example/article" } });
        expect(result).toHaveProperty("commentUpdate.reason", expect.stringContaining("the attached link to news.example is a web page"));
        expect(loadMedia).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("holds an entire malformed gallery rather than silently approving its text", async () => {
        const result = await run({ publication: { gallery: [{ url: link }, {}] }, branch: "review" });
        expect(result.success).toBe(true);
        expect(result).toHaveProperty("commentUpdate.reason", expect.stringContaining("could not be inspected"));
        expect(loadMedia).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("re-fetches media before cache reuse and reevaluates changed bytes at the same URL", async () => {
        expect((await run()).success).toBe(true);
        expect((await run()).success).toBe(true);
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        loadMedia.mockResolvedValue(asset("different bytes"));
        fetchMock.mockImplementation(async () => response(0.99));
        expect((await run()).success).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("cannot use a cached approval when media subsequently becomes unavailable", async () => {
        expect((await run()).success).toBe(true);
        loadMedia.mockRejectedValue(new Error("gone"));
        expect((await run()).success).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("includes the Google probability threshold in verdict cache identity", async () => {
        fetchMock.mockImplementation(async () => response(0.04));
        expect((await run()).success).toBe(true);
        expect((await run({ options: { googleMaxReviewProbability: "0.02" } })).success).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("records token usage and media hashes without storing media bytes, keys, or prompts", async () => {
        const cachePath = join(root, "cache.json");
        await run({ options: { cachePath, prompt: "private-operator-policy" } });
        const auditText = await readFile(join(root, "audit.jsonl"), "utf8");
        const audit = JSON.parse(auditText.trim());
        expect(audit.media).toEqual([{ sha256: asset().sha256, byteLength: asset().byteLength, mimeType: "image/png" }]);
        expect(audit.attempts[0].usage).toMatchObject({ inputTokens: 4321, outputTokens: 0 });
        expect(audit.attempts[0].googleDecision).toEqual({
            outcome: "allow",
            reviewProbability: 0.01,
            ruleViolationProbabilities: [0.01],
            mediaAssessableProbability: 0.99,
            maxReviewProbability: 0.05
        });
        const cache = await readFile(cachePath, "utf8");
        for (const text of [auditText, cache])
            for (const secret of [asset().data, "google-private-key", "private-operator-policy"]) expect(text).not.toContain(secret);
    });

    it("requires a Google provider for media inspection", async () => {
        const result = await run({ options: { apiFormat: "responses" } });
        expect(result).toMatchObject({ success: false, error: expect.stringContaining("Media inspection requires") });
        expect(loadMedia).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does not inspect a text-only publication", async () => {
        fetchMock.mockImplementation(async () => response(0.01, false));
        expect((await run({ publication: { content: "Hello world" } })).success).toBe(true);
        expect(loadMedia).not.toHaveBeenCalled();
    });
});

it("normalizes Google multimodal token totals without double counting modality subtotals", () => {
    expect(
        getProviderUsage({
            usage: { total_input_tokens: 40, total_output_tokens: 0, input_tokens_by_modality: [{ modality: "image", tokens: 30 }] }
        })
    ).toEqual({ inputTokens: 40, outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningTokens: 0 });
});
