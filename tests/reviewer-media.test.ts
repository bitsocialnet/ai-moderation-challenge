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
const link = "https://cdn.example.com/upload.png";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kXxkAAAAASUVORK5CYII=";

const asset = (mimeType: string, data: Buffer, type = "image") =>
    ({ type, mimeType, data: data.toString("base64"), sha256: "0".repeat(64), byteLength: data.length }) as never;
const png = asset("image/png", Buffer.from(PNG, "base64"));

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
        await expect(getReviewerImages([media])).rejects.toThrow(message);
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
    let respond: { google: () => Response; reviewer: () => Response };
    beforeEach(async () => {
        vi.resetModules();
        loadMedia.mockReset().mockResolvedValue(png);
        respond = { google: () => google(0.99), reviewer: () => reviewer("review") };
        fetchMock = vi.fn(async (url: string) => (url === GOOGLE_URL ? respond.google() : respond.reviewer()));
        vi.stubGlobal("fetch", fetchMock);
        root = await mkdtemp(join(tmpdir(), "reviewer-media-"));
    });
    afterEach(async () => {
        vi.unstubAllGlobals();
        await rm(root, { recursive: true, force: true });
    });

    const run = async (branch: "allow" | "review", { edit = false, options = {} } = {}) =>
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
                : { comment: { parentCid: "thread", content: "Synthetic reply", link } },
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
        respond = { google: response, reviewer: () => reviewer("allow") };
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
        loadMedia.mockResolvedValue(asset("video/mp4", Buffer.from("video"), "video"));
        expect(await run("review")).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("could not be checked (the reviewer cannot open video files)") }
        });
        expect(routes()).toEqual([GOOGLE_URL]);
    });

    it("rejects a content edit the reviewer confirms instead of queuing it", async () => {
        const result = await run("review", { edit: true });
        expect(result.success).toBe(false);
        expect(result).not.toHaveProperty("commentUpdate");
    });
});
