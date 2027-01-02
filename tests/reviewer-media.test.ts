import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import type { GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getReviewerImages } from "../src/reviewer-images.js";
import { withChallengeFixture } from "./challenge-fixture.js";

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));

const GOOGLE_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const REVIEWER_URL = "https://api.x.ai/v1/chat/completions";
const SOL_URL = "https://api.openai.com/v1/responses";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const backupReviewers = JSON.stringify([
    { apiUrl: SOL_URL, apiFormat: "responses", apiKey: "sol-key", model: "gpt-6.2-sol" },
    { apiUrl: GEMINI_URL, apiFormat: "chat-completions", apiKey: "gemini-key", model: "gemini-4-carbon" }
]);
const link = "https://cdn.example.com/upload.png";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kXxkAAAAASUVORK5CYII=";

const asset = (mimeType: string, data: Buffer, type = "image") =>
    ({ type, mimeType, data: data.toString("base64"), sha256: "0".repeat(64), byteLength: data.length }) as never;
const png = asset("image/png", Buffer.from(PNG, "base64"));
const video = asset("video/mp4", Buffer.from("video"), "video");

// A 2x2 GIF whose frames each paint one pixel, with codes kept at three bits by a clear code before every pixel.
const frame = (color: number, { x = 0, disposal = 0 } = {}) => {
    const bits = [4, color, 5].reduce((value, code, i) => value | (code << (3 * i)), 0);
    return Buffer.from([0x21, 0xf9, 4, disposal << 2, 0, 0, 0, 0, 0x2c, x, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, bits & 255, bits >> 8, 0]);
};
const gif = (...frames: Buffer[]) =>
    Buffer.concat([
        Buffer.from("GIF89a"),
        // Palette: black, red, green, blue.
        Buffer.from([2, 0, 2, 0, 0x81, 0, 0, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]),
        ...frames,
        Buffer.from([0x3b])
    ]);
const topRow = (base64: string) => {
    const bytes = Buffer.from(base64, "base64");
    const size = bytes.readUInt32BE(33);
    return inflateSync(bytes.subarray(41, 41 + size))
        .subarray(1, 7)
        .toString("hex");
};
const [WHITE, RED, GREEN, BLUE] = ["ffffff", "ff0000", "00ff00", "0000ff"];

const withPngChunk = (name: string, data = "") => {
    const bytes = Buffer.from(PNG, "base64");
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return asset("image/png", Buffer.concat([bytes.subarray(0, 33), size, Buffer.from(name + data), Buffer.alloc(4), bytes.subarray(33)]));
};
const restoringBytes = gif(...Array.from({ length: 100 }, () => frame(1, { disposal: 3 })));
restoringBytes.writeUInt16LE(2000, 6);
restoringBytes.writeUInt16LE(2000, 8);
const restoringGif = asset("image/gif", restoringBytes);

const largeFrames = (count: number, size: number, canvas = size) => {
    const large = frame(1);
    large.writeUInt16LE(size, 13);
    large.writeUInt16LE(size, 15);
    const bytes = gif(...Array.from({ length: count }, () => large));
    bytes.writeUInt16LE(canvas, 6);
    bytes.writeUInt16LE(canvas, 8);
    return asset("image/gif", bytes);
};

describe("reviewer images", () => {
    it("does not mistake text metadata for animation", async () => {
        await expect(getReviewerImages([withPngChunk("tEXt", "note\0acTL ANMF")])).resolves.toHaveLength(1);
    });

    it("passes still images through untouched", async () => {
        expect(await getReviewerImages([png])).toEqual([{ mimeType: "image/png", data: PNG }]);
    });

    it("composites GIF frames and honors their disposal", async () => {
        const frames = await getReviewerImages([
            asset("image/gif", gif(frame(1), frame(2, { x: 1, disposal: 2 }), frame(3, { x: 1, disposal: 3 }), frame(1, { x: 1 })))
        ]);
        expect(frames.map(({ data }) => topRow(data))).toEqual([RED + WHITE, RED + GREEN, RED + BLUE, RED + RED]);
    });

    it("samples long GIFs evenly, including the first and last frame", async () => {
        const frames = await getReviewerImages([
            asset("image/gif", gif(frame(1), ...Array.from({ length: 98 }, () => frame(2)), frame(3)))
        ]);
        expect(frames).toHaveLength(8);
        expect(topRow(frames[0]!.data)).toBe(RED + WHITE);
        expect(topRow(frames[4]!.data)).toBe(GREEN + WHITE);
        expect(topRow(frames[7]!.data)).toBe(BLUE + WHITE);
    });

    it.each([
        ["video", asset("video/mp4", Buffer.from("video"), "video"), "cannot open video files"],
        ["animated PNG", withPngChunk("acTL"), "animated PNG or WebP"],
        [
            "animated WebP",
            asset("image/webp", Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8X"), Buffer.from([10, 0, 0, 0, 2, ...Array(9).fill(0)])])),
            "animated PNG or WebP"
        ],
        ["GIF with many tiny frames that restore a large canvas", restoringGif, "too large to decode"],
        ["truncated GIF", asset("image/gif", gif().subarray(0, 13)), "could not be decoded"],
        ["huge GIF canvas", asset("image/gif", Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(7, 255)])), "too large to decode"],
        ["GIF frame larger than its canvas", largeFrames(1, 1000, 1), "extends past its canvas"],
        ["GIF frame offset past its canvas", asset("image/gif", gif(frame(1, { x: 2 }))), "extends past its canvas"],
        ["GIF with an excessive decoding cost", largeFrames(40, 2800), "too large to decode"]
    ])("reports %s as unchecked", async (_name, media, message) => {
        await expect(getReviewerImages([png, media])).rejects.toMatchObject({
            message: expect.stringContaining(message),
            asset: message.includes("cannot open") || message.includes("animated") ? media : undefined
        });
    });

    it.each(["video/webm", "audio/mp3", "application/pdf"])("passes %s on to a reviewer that opens every type", async (mimeType) => {
        const file = asset(mimeType, Buffer.from("file"), mimeType === "application/pdf" ? "document" : mimeType.split("/")[0]);
        expect(await getReviewerImages([file], { everyType: true })).toEqual([{ mimeType, data: "ZmlsZQ==" }]);
        await expect(getReviewerImages([withPngChunk("acTL")], { everyType: true })).rejects.toThrow("animated PNG or WebP");
    });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const google = (review: number, assessable = 0.99) =>
    json({
        answers: {
            decision: {
                type: "choice",
                choice: review > 0.5 ? "review" : "allow",
                probabilities: { allow: 1 - review, review },
                confidence: 0.9
            },
            rule_0: { type: "noul", noul: review, confidence: 0.9 },
            media_assessable: { type: "noul", noul: assessable, confidence: 0.9 }
        }
    });
const reviewer = (verdict: "allow" | "review") =>
    json({
        model: "grok-4.7",
        choices: [{ message: { content: JSON.stringify({ verdict, reason: "it breaks rule #1", matchedRuleIndexes: [0] }) } }]
    });
const blocked = () => json({ error: { code: "prohibited_content" } }, 400);

describe("reviewer-confirmed media holds", () => {
    let root: string;
    let fetchMock: ReturnType<typeof vi.fn>;
    let respond: { google: () => Response; reviewer: () => Response; gemini: () => Response };
    beforeEach(async () => {
        vi.resetModules();
        loadMedia.mockReset().mockResolvedValue(png);
        respond = { google: () => google(0.99), reviewer: () => reviewer("review"), gemini: () => reviewer("allow") };
        fetchMock = vi.fn(async (url: string) =>
            url === GOOGLE_URL ? respond.google() : url === GEMINI_URL ? respond.gemini() : respond.reviewer()
        );
        vi.stubGlobal("fetch", fetchMock);
        root = await mkdtemp(join(tmpdir(), "reviewer-media-"));
    });
    afterEach(async () => {
        vi.unstubAllGlobals();
        await rm(root, { recursive: true, force: true });
    });

    const run = async (
        branch: "allow" | "review",
        {
            edit = false,
            options = {},
            content = "Synthetic reply"
        }: { edit?: boolean; options?: Record<string, string>; content?: string } = {}
    ) =>
        withChallengeFixture((await import("../src/index.js")).default)({}).getChallenge({
            challengeSettings: {
                pendingApproval: branch === "review",
                options: {
                    apiUrl: REVIEWER_URL,
                    apiFormat: "chat-completions",
                    apiKey: "reviewer-key",
                    model: "grok-4.7",
                    reasoningEffort: "high",
                    triageApiFormat: "google-decisions",
                    triageModel: "gemini-decision-1",
                    triageApiKey: "google-key",
                    inspectMedia: "true",
                    prompt: "Synthetic policy.",
                    cachePath: "",
                    auditLogPath: join(root, "audit.jsonl"),
                    ...options,
                    branch
                }
            },
            challengeIndex: 0,
            challengeRequestMessage: edit
                ? { commentEdit: { commentCid: "edited", content: `See ${link}` } }
                : { comment: { parentCid: "thread", content, link } },
            community: { address: "board.example", rules: ["No sexually explicit media."] }
        } as unknown as GetChallengeArgs);
    const routes = () => fetchMock.mock.calls.map(([url]) => url);
    const audit = async () => JSON.parse((await readFile(join(root, "audit.jsonl"), "utf8")).trim());

    it.each([0.01, 0.2])("posts media Google does not find a likely violation in (%s) without the reviewer", async (review) => {
        respond.google = () => google(review);
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it.each([
        ["a confident violation", () => google(0.99)],
        ["unassessable media", () => google(0.01, 0.2)],
        ["a safety refusal", blocked],
        ["an outage", () => json({}, 503)]
    ])("posts when the reviewer allows after Google reports %s", async (_name, response) => {
        respond = { ...respond, google: response, reviewer: () => reviewer("allow") };
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL, REVIEWER_URL]);
        expect(await audit()).toMatchObject({ action: "approved", provider: { stage: "reviewer", model: "grok-4.7" } });
    });

    it("holds only with the reviewer's reason, after sending it the media and a neutral note about the refusal", async () => {
        respond.google = blocked;
        expect(await run("review")).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("it breaks") } });
        const body = JSON.parse(fetchMock.mock.calls[1]![1].body);
        expect(body.reasoning_effort).toBe("high");
        expect(body.messages[0].content).toMatch(/^Synthetic policy\.[\s\S]*If you are unsure[\s\S]*return allow/);
        const [text, image] = body.messages[1].content;
        expect(JSON.parse(text.text)).toMatchObject({
            publication: { content: "Synthetic reply" },
            mediaReview: { attachedImages: 1, firstCheck: expect.stringContaining("refused to process") }
        });
        expect(image).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}`, detail: "high" } });
        const entry = await audit();
        expect(entry).toMatchObject({ action: "queued_for_review", provider: { stage: "reviewer" } });
        expect(entry.attempts.map((attempt: { status: string }) => attempt.status)).toEqual(["blocked", "ok"]);
        expect(JSON.stringify(entry)).not.toContain(PNG);
    });

    it("sends images in the Responses format", async () => {
        respond.reviewer = () => json({ output_text: JSON.stringify({ verdict: "allow" }) });
        expect(await run("allow", { options: { apiFormat: "responses" } })).toEqual({ success: true });
        expect(JSON.parse(fetchMock.mock.calls[1]![1].body).input[1].content[1]).toEqual({
            type: "input_image",
            detail: "high",
            image_url: `data:image/png;base64,${PNG}`
        });
    });

    it("retries a briefly unavailable reviewer", async () => {
        let calls = 0;
        respond.reviewer = () => (++calls === 1 ? json({}, 503) : reviewer("allow"));
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL, REVIEWER_URL, REVIEWER_URL]);
    });

    it.each([
        [503, 3],
        [403, 1]
    ])("holds as unchecked when the reviewer keeps returning %s", async (status, calls) => {
        respond.reviewer = () => json({}, status);
        expect(await run("review")).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("could not check it") }
        });
        expect(routes()).toEqual([GOOGLE_URL, ...Array(calls).fill(REVIEWER_URL)]);
        expect(await audit()).toMatchObject({ action: "moderation_error" });
    });

    it("holds flagged video as unchecked instead of asking the reviewer to judge its text", async () => {
        loadMedia.mockResolvedValue(video);
        expect(await run("review")).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("could not be checked (the reviewer cannot open video files)") }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it.each(["allow", "review"] as const)("lets the backup that opens video decide (%s)", async (verdict) => {
        loadMedia.mockResolvedValue(video);
        respond.gemini = () => reviewer(verdict);
        const result = await run(verdict, { options: { backupReviewers } });
        if (verdict === "allow") expect(result).toEqual({ success: true });
        else expect(result).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("it breaks") } });
        expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL]);
        expect(JSON.parse(fetchMock.mock.calls[1]![1].body).messages[1].content[1].image_url.url).toBe("data:video/mp4;base64,dmlkZW8=");
        const entry = await audit();
        expect(entry.provider).toMatchObject({ model: "gemini-4-carbon" });
        expect(entry).not.toHaveProperty("uninspectedMedia");
    });

    it("judges the post without a video nobody could open when Google found no violation", async () => {
        loadMedia.mockResolvedValue(video);
        respond = { google: () => google(0.2, 0.2), reviewer: () => reviewer("allow"), gemini: () => json({}, 403) };
        expect(await run("allow", { options: { backupReviewers } })).toEqual({ success: true });
        expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL, REVIEWER_URL]);
        expect(JSON.parse(fetchMock.mock.calls[2]![1].body).messages[1].content).toEqual(expect.any(String));
        expect(await audit()).toMatchObject({
            action: "approved",
            uninspectedMedia: ["video/mp4: the reviewer cannot open video files"]
        });
    });

    it("shares a verdict made without the video between branches, then checks the video again", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            loadMedia.mockResolvedValue(video);
            respond = { google: () => google(0.2, 0.2), reviewer: () => reviewer("allow"), gemini: () => json({}, 403) };
            const options = { backupReviewers };
            expect(await run("allow", { options })).toEqual({ success: true });
            await run("review", { options });
            expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL, REVIEWER_URL]);
            await vi.advanceTimersByTimeAsync(30_000);
            respond.gemini = () => reviewer("review");
            expect(await run("review", { options })).toMatchObject({ commentUpdate: { reason: expect.stringContaining("it breaks") } });
            expect(routes().slice(3)).toEqual([GOOGLE_URL, GEMINI_URL]);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["next to an image", png],
        ["next to a video Gemini opens", video]
    ])("holds a damaged GIF %s even when Google found no violation", async (_name, other) => {
        loadMedia.mockImplementation(async (url: string) => (url === link ? other : asset("image/gif", gif().subarray(0, 13))));
        respond = { google: () => google(0.2, 0.2), reviewer: () => reviewer("allow"), gemini: () => reviewer("allow") };
        expect(await run("review", { content: "https://cdn.example.com/broken.gif", options: { backupReviewers } })).toMatchObject({
            commentUpdate: { reason: expect.stringContaining("a GIF could not be decoded") }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it("still holds a post whose text breaks a rule when its video cannot be opened", async () => {
        loadMedia.mockResolvedValue(video);
        respond.google = () => google(0.2, 0.2);
        expect(await run("review")).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("it breaks") } });
    });

    it("still has a video reviewed when another file in the post cannot be opened by anyone", async () => {
        loadMedia.mockImplementation(async (url: string) => (url === link ? video : withPngChunk("acTL")));
        respond = { ...respond, google: () => google(0.2, 0.2), gemini: () => reviewer("review") };
        expect(await run("review", { content: "https://cdn.example.com/animated.png", options: { backupReviewers } })).toMatchObject({
            commentUpdate: { reason: expect.stringContaining("it breaks") }
        });
        expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL]);
        const content = JSON.parse(fetchMock.mock.calls[1]![1].body).messages[1].content;
        expect(content.slice(1).map((part: { image_url: { url: string } }) => part.image_url.url)).toEqual([
            "data:video/mp4;base64,dmlkZW8="
        ]);
        expect(await audit()).toMatchObject({ uninspectedMedia: ["image/png: the reviewer cannot open animated PNG or WebP files"] });
    });

    it("keeps showing the reviewer the files it can open", async () => {
        loadMedia.mockImplementation(async (url: string) => (url === link ? png : video));
        respond = { ...respond, google: () => google(0.2, 0.2), reviewer: () => reviewer("allow") };
        expect(await run("allow", { content: "https://cdn.example.com/clip.mp4" })).toEqual({ success: true });
        const content = JSON.parse(fetchMock.mock.calls[1]![1].body).messages[1].content;
        expect(content.slice(1).map((part: { image_url: { url: string } }) => part.image_url.url)).toEqual([
            `data:image/png;base64,${PNG}`
        ]);
    });

    it.each([
        ["Google also found a likely violation", () => google(0.9, 0.2)],
        ["Google refused the video", blocked],
        ["Google was unavailable", () => json({}, 503)]
    ])("holds a video nobody could open when %s", async (_name, response) => {
        loadMedia.mockResolvedValue(video);
        respond = { google: response, reviewer: () => reviewer("allow"), gemini: () => json({}, 403) };
        expect(await run("review", { options: { backupReviewers } })).toMatchObject({
            commentUpdate: { reason: expect.stringContaining("cannot open video files") }
        });
        expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL]);
    });

    it("says a video was refused when the backup that opens it refuses", async () => {
        loadMedia.mockResolvedValue(video);
        respond.google = () => google(0.2, 0.2);
        respond.gemini = () => json({ choices: [{ finish_reason: "content_filter: PROHIBITED_CONTENT", index: 0 }] });
        expect(await run("review", { options: { backupReviewers } })).toMatchObject({
            commentUpdate: { reason: expect.stringContaining("refused to assess") }
        });
        expect(routes()).toEqual([GOOGLE_URL, GEMINI_URL]);
    });

    it("rejects an edit whose video cannot be opened", async () => {
        loadMedia.mockResolvedValue(video);
        respond = { ...respond, google: () => google(0.2, 0.2), reviewer: () => reviewer("allow") };
        expect((await run("review", { edit: true })).success).toBe(false);
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it("rejects a content edit the reviewer confirms instead of queuing it", async () => {
        const result = await run("review", { edit: true });
        expect(result.success).toBe(false);
        expect(result).not.toHaveProperty("commentUpdate");
    });
});
