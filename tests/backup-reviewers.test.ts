import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withChallengeFixture } from "./challenge-fixture.js";

const TRIAGE_URL = "https://triage.example/v1/responses";
const GROK_URL = "https://api.x.ai/v1/chat/completions";
const SOL_URL = "https://api.openai.com/v1/responses";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const backupReviewers = JSON.stringify([
    { apiUrl: SOL_URL, apiFormat: "responses", apiKey: "sol-secret", model: "gpt-6.2-sol", reasoningEffort: "high" },
    { apiUrl: GEMINI_URL, apiFormat: "chat-completions", apiKey: "gemini-secret", model: "gemini-4-carbon" }
]);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const verdictText = (verdict: string) => JSON.stringify({ verdict, reason: "it appears to break rule #1", matchedRuleIndexes: [0] });
const chat = (verdict: string) => json({ choices: [{ message: { content: verdictText(verdict) } }] });
const responses = (verdict: string) =>
    json({ output: [{ type: "message", content: [{ type: "output_text", text: verdictText(verdict) }] }] });

// Bodies recorded from the live APIs on 2027-01-01 and 2026-09-02. xAI uses one code for both cases.
const grokRefusal = () => json({ code: "permission-denied", error: "I'm sorry, I can't help with that request." }, 403);
const grokNoCredits = () =>
    json(
        { code: "permission-denied", error: "Your team has either used all available credits or reached its monthly spending limit." },
        403
    );
const geminiRefusal = () => json({ choices: [{ finish_reason: "content_filter: PROHIBITED_CONTENT", index: 0 }] });
const solRefusal = () => json({ output: [{ type: "message", content: [{ type: "refusal", refusal: "I can't help with that." }] }] });

describe("backup reviewers", () => {
    let root: string;
    let respond: Record<string, () => Response | Promise<Response>>;
    let fetchMock: ReturnType<typeof vi.fn>;
    beforeEach(async () => {
        vi.resetModules();
        root = await mkdtemp(join(tmpdir(), "backup-reviewers-"));
        respond = {
            [TRIAGE_URL]: () => responses("review"),
            [GROK_URL]: () => chat("review"),
            [SOL_URL]: () => responses("allow"),
            [GEMINI_URL]: () => chat("allow")
        };
        fetchMock = vi.fn(async (url: string) => respond[url]!());
        vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(async () => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        await rm(root, { recursive: true, force: true });
    });

    const entryFor = (branch: string, options: Record<string, string> = {}) => ({
        pendingApproval: branch === "review",
        options: {
            apiUrl: GROK_URL,
            apiFormat: "chat-completions",
            apiKey: "grok-secret",
            model: "grok-4.7",
            triageApiUrl: TRIAGE_URL,
            triageModel: "luna",
            backupReviewers,
            prompt: "Synthetic policy.",
            cachePath: join(root, "cache.json"),
            auditLogPath: join(root, "audit.jsonl"),
            ...options,
            branch
        }
    });
    const factory = async () => withChallengeFixture((await import("../src/index.js")).default)({});
    const run = async (branch: "allow" | "review", options: Record<string, string> = {}) =>
        (await factory()).getChallenge({
            challengeSettings: entryFor(branch, options),
            challengeIndex: 0,
            challengeRequestMessage: { comment: { parentCid: "thread", content: "Synthetic reply" } },
            community: { address: "board.example", rules: ["No spam."] }
        } as unknown as GetChallengeArgs);
    const validate = async (options: Record<string, string>, extra = {}) =>
        (await factory()).validateChallengeSettings({ challengeSettings: { ...entryFor("allow", options), ...extra } } as never);
    const routes = () => fetchMock.mock.calls.map(([url]) => url).filter((url) => url !== TRIAGE_URL);
    const audit = async () =>
        (await readFile(join(root, "audit.jsonl"), "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));

    it("does not ask a backup when the primary answers", async () => {
        expect(await run("review")).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("break rule") } });
        expect(routes()).toEqual([GROK_URL]);
    });

    it.each([
        ["a missing model", () => json({ error: "not found" }, 404), "http"],
        ["exhausted credits", grokNoCredits, "http"],
        ["a server error", () => json({}, 503), "http"],
        ["rate limiting", () => json({}, 429), "http"],
        ["an invalid answer", () => json({ choices: [] }), "invalid-response"],
        ["a network failure", () => Promise.reject(new TypeError("fetch failed")), "network"],
        ["a refusal", grokRefusal, "refusal"]
    ])("asks the next reviewer once after %s", async (_name, failure, errorKind) => {
        respond[GROK_URL] = failure;
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GROK_URL, SOL_URL]);
        const [entry] = await audit();
        expect(entry).toMatchObject({
            action: "approved",
            provider: { stage: "reviewer", apiHost: "api.openai.com", model: "gpt-6.2-sol", fallbackFromModel: "grok-4.7" }
        });
        expect(entry.attempts.at(-2)).toMatchObject({ apiHost: "api.x.ai", status: "error", errorKind });
    });

    it("sends each backup its own key, format and effort, and lets it hold a post", async () => {
        respond[GROK_URL] = grokRefusal;
        respond[SOL_URL] = () => responses("review");
        expect(await run("review")).toMatchObject({ success: true, commentUpdate: { reason: expect.stringContaining("break rule") } });
        const [, init] = fetchMock.mock.calls.at(-1)!;
        expect(init.headers.authorization).toBe("Bearer sol-secret");
        expect(JSON.parse(init.body)).toMatchObject({
            model: "gpt-6.2-sol",
            reasoning: { effort: "high" },
            text: { format: { strict: true } }
        });
    });

    it("moves past a hanging reviewer after 60 seconds", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        fetchMock.mockImplementation((url: string, { signal }: RequestInit) =>
            url === GROK_URL
                ? new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)))
                : Promise.resolve(respond[url]!())
        );
        const result = run("allow");
        await vi.waitFor(() => expect(routes()).toEqual([GROK_URL]));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await result).toEqual({ success: true });
        expect(routes()).toEqual([GROK_URL, SOL_URL]);
    });

    it("reaches the last reviewer and retries only that one", async () => {
        respond[GROK_URL] = () => json({}, 503);
        respond[SOL_URL] = () => json({}, 500);
        let calls = 0;
        respond[GEMINI_URL] = () => (++calls === 1 ? json({}, 503) : chat("allow"));
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GROK_URL, SOL_URL, GEMINI_URL, GEMINI_URL]);
    });

    it("says the content was refused when no reviewer could judge it", async () => {
        respond[GROK_URL] = grokRefusal;
        respond[SOL_URL] = solRefusal;
        respond[GEMINI_URL] = geminiRefusal;
        expect(await run("review")).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("refused to assess its content") }
        });
        expect(routes()).toEqual([GROK_URL, SOL_URL, GEMINI_URL]);
        const [entry] = await audit();
        expect(entry.action).toBe("moderation_error");
        expect(entry.attempts.slice(1).map((attempt: { errorKind: string }) => attempt.errorKind)).toEqual([
            "refusal",
            "refusal",
            "refusal"
        ]);
    });

    it("keeps the unavailable reason when every reviewer is down", async () => {
        respond[GROK_URL] = grokNoCredits;
        respond[SOL_URL] = respond[GEMINI_URL] = () => json({}, 401);
        expect(await run("review")).toMatchObject({
            success: true,
            commentUpdate: { reason: expect.stringContaining("temporarily unavailable") }
        });
        expect(await run("allow")).toMatchObject({ success: false });
        expect(await run("allow", { fallbackModel: "grok-old" })).toMatchObject({ success: false });
        expect((await audit()).at(-1).provider).toEqual({
            stage: "reviewer",
            apiHost: "api.x.ai",
            apiFormat: "chat-completions",
            model: "grok-4.7"
        });
    });

    it("reports a refusal without any backup configured", async () => {
        respond[GROK_URL] = grokRefusal;
        expect(await run("review", { backupReviewers: "" })).toMatchObject({
            commentUpdate: { reason: expect.stringContaining("refused to assess its content") }
        });
        expect(routes()).toEqual([GROK_URL]);
    });

    it("keeps the backup's identity for cached verdicts and stores no keys", async () => {
        respond[GROK_URL] = grokRefusal;
        await run("allow");
        vi.resetModules();
        expect(await run("allow")).toEqual({ success: true });
        expect(routes()).toEqual([GROK_URL, SOL_URL]);
        expect((await audit())[1]).toMatchObject({ source: "cache", provider: { apiHost: "api.openai.com", model: "gpt-6.2-sol" } });
        const files = (await readFile(join(root, "audit.jsonl"), "utf8")) + (await readFile(join(root, "cache.json"), "utf8"));
        expect(files).not.toMatch(/secret/);
    });

    it("credits the backup that decided when it serves the primary's model", async () => {
        respond[GROK_URL] = () => json({}, 503);
        const sameModel = JSON.stringify([{ apiUrl: GEMINI_URL, apiFormat: "chat-completions", model: "grok-4.7" }]);
        await run("allow", { backupReviewers: sameModel });
        vi.resetModules();
        await run("allow", { backupReviewers: sameModel });
        const provider = { apiHost: "generativelanguage.googleapis.com", model: "grok-4.7", fallbackFromModel: "grok-4.7" };
        expect(await audit()).toMatchObject([
            { source: "provider", provider },
            { source: "cache", provider }
        ]);
    });

    it.each([
        ["text that is not JSON", "sol-secret"],
        ["a provider without a model", JSON.stringify([{ apiUrl: SOL_URL, apiFormat: "responses", apiKey: "sol-secret" }])],
        [
            "a key sent over http",
            JSON.stringify([{ apiUrl: "http://a.example", apiFormat: "responses", apiKey: "sol-secret", model: "m" }])
        ],
        ["Google Decisions", JSON.stringify([{ apiUrl: GEMINI_URL, apiFormat: "google-decisions", apiKey: "sol-secret", model: "m" }])]
    ])("rejects %s without echoing the key", async (_name, value) => {
        const error = await validate({ backupReviewers: value }).then(
            () => undefined,
            (reason: Error) => reason.message
        );
        expect(error).toMatch(/backupReviewers must be a JSON array/);
        expect(error).not.toContain("sol-secret");
    });

    it("never publishes the backup keys", async () => {
        await expect(validate({}, { publicOptions: ["backupReviewers"] })).rejects.toThrow(/backupReviewers must not be listed/);
    });
});
