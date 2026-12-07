import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getChallengeVerification } from "../node_modules/@pkcprotocol/pkc-js/dist/node/runtime/node/community/challenges/index.js";
import factory from "../src/index.js";

const runtimeLog = Object.assign(vi.fn(), { child: () => runtimeLog, error: vi.fn(), trace: vi.fn(), warn: vi.fn() });

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));

const options = {
    apiFormat: "google-decisions",
    apiKey: "fixture",
    inspectMedia: "true",
    prompt: "Apply the board rules.",
    cachePath: "",
    auditLogPath: ""
};
const name = "@bitsocial/ai-moderation-challenge";
const community = {
    address: "test.example",
    _log: runtimeLog,
    rules: ["Hold a red image for review."],
    settings: {
        challenges: [
            { name, options: { ...options, branch: "allow" }, exclude: [{ challenges: [1] }] },
            { name, options: { ...options, branch: "review" }, pendingApproval: true, exclude: [{ challenges: [0] }] }
        ]
    },
    _pkc: {
        settings: { challenges: { [name]: factory } },
        getComment: () => {
            throw Error("Unexpected PKC fetch");
        }
    }
};
const publication = {
    author: { address: "poster.example" },
    title: "Attachment",
    link: "https://media.example/opaque.png",
    signature: { signature: "same-signed-publication" }
};
// Every PKC request carries its own id; branches of one request share an evaluation, a new request re-inspects.
let requestCount = 0;
const verify = () =>
    getChallengeVerification({
        challengeRequestMessage: { challengeRequestId: new Uint8Array([++requestCount]), comment: publication },
        community,
        getChallengeAnswers: () => {
            throw Error("Unexpected interactive challenge");
        }
    } as unknown as Parameters<typeof getChallengeVerification>[0]);
const asset = (content: string) => ({
    type: "image",
    mimeType: "image/png",
    byteLength: content.length,
    data: Buffer.from(content).toString("base64"),
    sha256: createHash("sha256").update(content).digest("hex")
});
const block = asset("red"),
    safe = asset("green");

describe("PKC paired moderation branches", () => {
    const provider = vi.fn();
    beforeEach(() => {
        loadMedia.mockReset();
        provider.mockReset().mockImplementation(async (_url, init) => {
            const p = JSON.parse(init.body).input[1].data === block.data ? 0.99 : 0.01;
            return Response.json({
                answers: {
                    decision: {
                        type: "choice",
                        choice: p > 0.5 ? "review" : "allow",
                        probabilities: { allow: 1 - p, review: p },
                        confidence: 0.99
                    },
                    rule_0: { type: "noul", noul: p, confidence: 0.99 },
                    media_assessable: { type: "noul", noul: 0.99, confidence: 0.99 }
                }
            });
        });
        vi.stubGlobal("fetch", provider);
    });
    afterEach(() => vi.unstubAllGlobals());
    it("queues from the original bytes and inspects the URL again on a new request for the same signed publication", async () => {
        loadMedia.mockResolvedValueOnce(block).mockResolvedValue(safe);
        const first = await verify();
        expect(first).toMatchObject({ challengeSuccess: true, pendingApproval: true });
        expect(first.aggregatedCommentUpdate?.reason).toContain("violate");
        expect(loadMedia).toHaveBeenCalledTimes(1);
        expect(provider).toHaveBeenCalledTimes(1);
        const next = await verify();
        expect(next).toMatchObject({ challengeSuccess: true });
        expect(next.pendingApproval).not.toBe(true);
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(provider).toHaveBeenCalledTimes(2);
    });
    it("queues a Google safety block with its reason and one provider attempt", async () => {
        loadMedia.mockResolvedValue(asset("blocked input"));
        provider.mockImplementation(() => Response.json({ error: { code: "prohibited_content" } }, { status: 400 }));
        expect(await verify()).toMatchObject({
            challengeSuccess: true,
            pendingApproval: true,
            aggregatedCommentUpdate: { reason: expect.stringContaining("blocked the submitted input") }
        });
        expect(loadMedia).toHaveBeenCalledTimes(1);
        expect(provider).toHaveBeenCalledTimes(1);
    });

    it("keeps separate provider configurations independent even on the same PKC request", async () => {
        loadMedia.mockResolvedValue(asset("separate profiles"));
        const request = { comment: publication };
        const invoke = (branch: string, prompt: string) =>
            factory({
                challengeSettings: { name, options: { ...options, branch, prompt }, pendingApproval: branch === "review" }
            }).getChallenge({
                log: runtimeLog,
                challengeIndex: 0,
                community,
                challengeRequestMessage: request
            } as unknown as Parameters<ReturnType<typeof factory>["getChallenge"]>[0]);

        await invoke("allow", "First policy");
        await invoke("review", "Different policy");
        expect(loadMedia).toHaveBeenCalledTimes(2);
        expect(provider).toHaveBeenCalledTimes(2);
    });

    it("keeps the retrieval hold when the host recovers before the second branch", async () => {
        loadMedia.mockRejectedValueOnce(new Error("temporarily unavailable")).mockResolvedValue(safe);
        expect(await verify()).toMatchObject({
            challengeSuccess: true,
            pendingApproval: true,
            aggregatedCommentUpdate: { reason: expect.stringContaining("could not be inspected") }
        });
        expect(loadMedia).toHaveBeenCalledTimes(1);
        expect(provider).not.toHaveBeenCalled();
    });
});
