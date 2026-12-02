import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { createUsageReport, estimateCost, validateRates } from "../scripts/moderation-usage.mjs";
import { comparePredictions, evaluationMain, liveEvaluation, validateCorpus, validateProfile } from "../scripts/moderation-evaluate.mjs";
import { withChallengeFixture } from "./challenge-fixture.js";

const { loadMedia } = vi.hoisted(() => ({ loadMedia: vi.fn() }));
vi.mock("../src/media.js", () => ({ loadMedia, DEFAULT_MEDIA_MAX_BYTES: 15 * 1024 * 1024 }));
vi.mock("@pkcprotocol/pkc-logger", () => ({ default: () => Object.assign(vi.fn(), { error: vi.fn(), trace: vi.fn() }) }));

const rates = {
    currency: "USD",
    providers: [
        {
            apiHost: "provider.example",
            model: "model",
            inputPerMillion: 2,
            outputPerMillion: 4,
            cacheAccounting: "reported",
            cachedInputPerMillion: 0.2,
            cacheWriteInputPerMillion: 2.5,
            reasoningAccounting: "included-in-output"
        }
    ]
};
const attempt = {
    stage: "triage",
    apiHost: "provider.example",
    requestedModel: "model",
    status: "ok",
    elapsedMs: 20,
    usage: { inputTokens: 1000, outputTokens: 100, cachedInputTokens: 600, cacheWriteInputTokens: 200 }
};
const provider = { stage: "triage", apiHost: "provider.example", model: "model" };
const corpus = {
    version: 1,
    cases: [
        {
            id: "synthetic-allow",
            provenance: "synthetic",
            rationale: "Ordinary question.",
            expected: "allow",
            rules: ["No spam"],
            publication: { kind: "post", content: "A gardening question." }
        }
    ]
};

const googleEndpoint = "https://generativelanguage.googleapis.com/v1beta/decisions";
const mediaLink = "https://source.example/2025/08/12/revealing-filename.png?label=private#hint";
const mediaPublication = { kind: "post", title: "Media attachment", link: mediaLink, linkHtmlTagName: "img" };
const mediaCorpus = { version: 1, cases: [{ ...corpus.cases[0], publication: mediaPublication }] };
const mediaProfile = { id: "google-test", apiKeyEnv: "GEMINI_API_KEY", options: { apiFormat: "google-decisions", inspectMedia: "true" } };
const mediaRunOptions = { maxRequests: 1, maxRequestBytes: 64_000, env: { GEMINI_API_KEY: "synthetic-key" } };
const shaOfBytes = (value: string) => createHash("sha256").update(value).digest("hex");
const inlineFixture = "test media bytes";
const inlineAsset = {
    type: "image",
    mimeType: "image/png",
    data: Buffer.from(inlineFixture).toString("base64"),
    sha256: shaOfBytes(inlineFixture),
    byteLength: Buffer.byteLength(inlineFixture)
};

const runMediaEvaluation = async (settings: { blindMediaMetadata?: boolean; maxRequestBytes?: number } = {}) => {
    vi.resetModules();
    loadMedia.mockReset().mockResolvedValue(inlineAsset);
    const factory = withChallengeFixture((await import("../src/index.js")).default);
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
        Response.json({
            answers: {
                decision: { type: "choice", choice: "allow", probabilities: { allow: 0.99, review: 0.01 }, confidence: 0.99 },
                rule_0: { type: "noul", noul: 0.01, confidence: 0.99 },
                media_assessable: { type: "noul", noul: 0.99, confidence: 0.99 }
            }
        })
    );
    const report = await liveEvaluation(mediaCorpus, mediaProfile, { ...mediaRunOptions, ...settings, factory, fetchImpl: fetch });
    return { report, fetch };
};

describe("offline moderation usage report", () => {
    it("ignores cached attempts, counts retry failures and preserves unknown costs without leaking fields", () => {
        const report = createUsageReport(rates);
        report.add({
            version: 1,
            source: "provider",
            action: "approved",
            provider,
            publication: { content: "private publication" },
            apiKey: "private-key",
            attempts: [{ ...attempt, status: "error", httpStatus: 429, usage: undefined }, attempt]
        });
        report.add({ version: 1, source: "cache", action: "approved", attempts: [attempt] });
        report.add({
            version: 1,
            source: "provider",
            action: "moderation_error",
            provider,
            attempts: [{ ...attempt, status: "error", errorKind: "timeout", usage: undefined }]
        });
        report.add({ version: 1, source: "rule", action: "queued_for_review" });
        report.add({ version: 1, source: "provider", action: "approved", provider: { ...provider, stage: "reviewer" } });
        const result = report.finish();
        expect(result).toMatchObject({
            auditedCacheHits: 1,
            providerDecisions: 3,
            deterministicDecisions: 1,
            legacyEntriesWithoutAttempts: 1,
            reached: { triage: 2 },
            providers: [
                {
                    requests: 3,
                    throttled: 1,
                    timeouts: 1,
                    pricedRequests: 1,
                    unknownCostRequests: 2,
                    estimatedTotalCostUsd: null,
                    reportedTokens: { inputTokens: { total: 1000, requests: 1 } }
                }
            ]
        });
        expect(JSON.stringify(result)).not.toContain("private");
        expect(result.providers[0].estimatedKnownCostUsd).toBeCloseTo(0.00142);
    });
    it("does not fabricate missing token decomposition, rates, or reasoning billing", () => {
        expect(estimateCost({ ...attempt, usage: { inputTokens: 1000, outputTokens: 10 } }, rates)).toBeUndefined();
        expect(estimateCost(attempt)).toBeUndefined();
        expect(estimateCost({ ...attempt, usage: { ...attempt.usage, cachedInputTokens: 1001 } }, rates)).toBeUndefined();
        expect(() => validateRates({ ...rates, providers: [{ ...rates.providers[0], outputPerMillion: -1 }] })).toThrow();
        expect(() => validateRates({ ...rates, providers: [{ ...rates.providers[0], reasoningAccounting: "guess" }] })).toThrow();
    });
    it("ignores malformed audit records while retaining valid legacy provider entries", () => {
        const report = createUsageReport();
        for (const entry of [
            { version: 1, source: "provider" },
            { version: 1, source: "provider", action: "approved" },
            { version: 1, source: "provider", action: "approved", provider: { stage: "triage" } },
            { version: 1, source: "provider", action: "bogus", provider },
            ...[null, {}, "not-an-array"].map((attempts) => ({ version: 1, source: "provider", action: "approved", provider, attempts })),
            { version: 1, source: "cache" },
            { version: 1, mode: "shadow" }
        ])
            report.add(entry);
        report.add({ version: 1, source: "provider", action: "approved", provider });
        report.add({
            version: 1,
            source: "provider",
            action: "queued_for_review",
            provider: { apiHost: "legacy.example", model: "legacy" }
        });
        expect(report.finish()).toMatchObject({
            ignoredLines: 9,
            auditEntries: 2,
            providerDecisions: 2,
            legacyEntriesWithoutAttempts: 2,
            finishedAt: { triage: 1, unknown: 1 },
            providers: []
        });
    });
    it("keeps shadow usage separate from decision funnels and validates input lines", () => {
        const report = createUsageReport();
        report.add({ version: 1, mode: "shadow", attempts: [{ ...attempt, stage: "jev" }] });
        report.add({ publication: "unrelated record" });
        report.invalidLine();
        expect(report.finish()).toMatchObject({
            shadowEntries: 1,
            providerDecisions: 0,
            ignoredLines: 2,
            reached: { jev: 0 },
            providers: [{ mode: "shadow", stage: "jev", unknownCostRequests: 1 }]
        });
    });
});

describe("repeatable moderation evaluation", () => {
    it("validates the committed synthetic corpus without requests", async () => {
        const body = JSON.parse(await readFile(new URL("../evaluations/moderation-corpus.json", import.meta.url), "utf8"));
        expect(validateCorpus(body).cases).toHaveLength(12);
        expect(body.cases.every((item: { provenance: string }) => item.provenance === "synthetic")).toBe(true);
    });
    it("validates the public media corpus and Google profile without credentials or requests", async () => {
        const body = JSON.parse(await readFile(new URL("../evaluations/google-decisions-media.json", import.meta.url), "utf8"));
        const profile = JSON.parse(await readFile(new URL("../evaluations/google-decisions-profile.json", import.meta.url), "utf8"));
        const tariffs = JSON.parse(await readFile(new URL("../evaluations/google-decisions-rates.json", import.meta.url), "utf8"));
        expect(validateCorpus(body).cases).toHaveLength(16);
        expect(body.cases.every((item: { provenance: string }) => item.provenance === "synthetic")).toBe(true);
        expect(body.assets).toHaveLength(4);
        expect(validateProfile(profile, { GEMINI_API_KEY: "synthetic-test-key" })).toMatchObject({
            apiFormat: "google-decisions",
            inspectMedia: "true",
            googleMaxReviewProbability: "0.05"
        });
        expect(validateRates(tariffs).providers[0]).toMatchObject({ inputPerMillion: 0.1, outputPerMillion: 0 });
    });
    it("accepts gallery replies but rejects identifying or malformed gallery fixtures", () => {
        const publication = { kind: "reply", gallery: [{ url: "https://media.example/1.jpg", htmlTagName: "img" }] };
        expect(validateCorpus({ ...corpus, cases: [{ ...corpus.cases[0], publication }] }).cases).toHaveLength(1);
        for (const gallery of [null, {}, [{}], [{ url: "x", author: "private" }], [{ url: "x", htmlTagName: "script" }]])
            expect(() => validateCorpus({ ...corpus, cases: [{ ...corpus.cases[0], publication: { ...publication, gallery } }] })).toThrow(
                /gallery/
            );
    });
    it("requires independent real-label provenance and disallows identifying publication fields", () => {
        expect(() => validateCorpus({ ...corpus, cases: [{ ...corpus.cases[0], provenance: "reviewed-real" }] })).toThrow();
        expect(() =>
            validateCorpus({
                ...corpus,
                cases: [{ ...corpus.cases[0], publication: { ...corpus.cases[0].publication, author: "private" } }]
            })
        ).toThrow();
    });
    it("rejects edit fixtures that bypass moderation or include ignored link/title fields", () => {
        for (const publication of [
            { kind: "commentEdit" },
            { kind: "commentEdit", link: "https://article.example/story" },
            { kind: "commentEdit", content: "Changed text", title: "Ignored" },
            { kind: "commentEdit", content: "Changed text", link: "https://article.example/story" },
            { kind: "commentEdit", content: "Changed text", linkHtmlTagName: "img" },
            { kind: "commentEdit", content: "Changed text", gallery: [{ url: "https://media.example/1.jpg" }] }
        ])
            expect(() => validateCorpus({ ...corpus, cases: [{ ...corpus.cases[0], publication }] })).toThrow(/Content-edit cases/);
        expect(
            validateCorpus({ ...corpus, cases: [{ ...corpus.cases[0], publication: { kind: "commentEdit", content: "Changed text" } }] })
                .cases
        ).toHaveLength(1);
    });
    it("reports missing and wrong labels separately and rejects unknown predictions", () => {
        expect(comparePredictions(corpus, [])).toMatchObject({ missing: 1, falseReviews: 0, correct: 0 });
        expect(comparePredictions(corpus, [{ id: "synthetic-allow", verdict: "review" }])).toMatchObject({
            missing: 0,
            falseReviews: 1,
            correct: 0
        });
        expect(() => comparePredictions(corpus, [{ id: "unknown", verdict: "allow" }])).toThrow();
    });
    it("requires environment credentials and explicit safe provider settings", () => {
        expect(() => validateProfile({ id: "x", options: { apiKey: "secret" } })).toThrow();
        expect(() => validateProfile({ id: "x", options: { apiUrl: "https://provider.example?key=secret" } })).toThrow();
        expect(() => validateProfile({ id: "x", options: {}, apiKeyEnv: "MISSING" }, {})).toThrow();
        expect(() => validateProfile({ id: "x", options: { inspectMedia: "yes" } })).toThrow(/inspectMedia/);
        for (const googleMaxReviewProbability of ["", "0", "0.009", "0.5", "0.9", "Infinity", "NaN"])
            expect(() => validateProfile({ id: "x", options: { googleMaxReviewProbability } })).toThrow(/threshold/);
        for (const googleMaxReviewProbability of ["0.01", "0.499"])
            expect(validateProfile({ id: "x", options: { googleMaxReviewProbability } })).toMatchObject({ googleMaxReviewProbability });
    });
    it("separates media acquisition holds from successful model classifications", async () => {
        const result = await liveEvaluation(
            { ...corpus, cases: [{ ...corpus.cases[0], expected: "review" }] },
            { id: "media-hold", options: { inspectMedia: "true" } },
            {
                maxRequests: 1,
                maxRequestBytes: 128_000_000,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }) => {
                        await writeFile(
                            challengeSettings.options.auditLogPath,
                            JSON.stringify({
                                version: 1,
                                source: "rule",
                                rule: "media-inspection-unavailable",
                                action: "queued_for_review",
                                reason: "PRIVATE acquisition details",
                                media: [{ sha256: "a".repeat(64), mimeType: "image/jpeg", byteLength: 42, data: "PRIVATE bytes" }]
                            }) + "\n"
                        );
                        return { success: false };
                    }
                })
            }
        );
        expect(result.predictions[0]).toMatchObject({
            verdict: "review",
            modelEvaluated: false,
            mediaInspectionUnavailable: true,
            providerRequests: 0,
            media: [{ sha256: "a".repeat(64), mimeType: "image/jpeg", byteLength: 42 }]
        });
        expect(result.comparison.metricsByProvenance.synthetic).toMatchObject({
            routing: { correct: 1 },
            classifier: { confidentDecisions: 0, coverage: 0, correct: 0, abstentions: 0 },
            modelEvaluatedCases: 0,
            mediaInspectionUnavailable: 1
        });
        expect(JSON.stringify(result)).not.toContain("PRIVATE");
    });
    it("scores decisive Google outcomes separately from abstentions and final provider failures", async () => {
        const googleProvider = { ...provider, apiFormat: "google-decisions" };
        const google = (outcome: string, reviewProbability: number, mediaAssessableProbability = 0.99) => ({
            ...attempt,
            apiFormat: googleProvider.apiFormat,
            verdict: outcome === "allow" ? "allow" : "review",
            googleDecision: {
                outcome,
                reviewProbability,
                ruleViolationProbabilities: [reviewProbability],
                mediaAssessableProbability,
                maxReviewProbability: 0.05,
                rawResponse: "PRIVATE provider data"
            }
        });
        const failure = { ...attempt, status: "error", errorKind: "timeout" };
        const observations = [
            { id: "allow", expected: "allow", action: "approved", attempts: [failure, google("allow", 0.01)] },
            { id: "violation", expected: "review", action: "queued_for_review", attempts: [google("violation", 0.99)] },
            { id: "uncertain", expected: "review", action: "queued_for_review", attempts: [google("uncertain", 0.6)] },
            { id: "unassessable", expected: "allow", action: "queued_for_review", attempts: [google("unassessable", 0.99, 0.1)] },
            { id: "failed", expected: "review", action: "moderation_error", attempts: [google("violation", 0.99), failure] },
            { id: "postprocess-failed", expected: "review", action: "moderation_error", attempts: [google("violation", 0.99)] },
            { id: "cached-uncertain", expected: "review", action: null, attempts: [] }
        ];
        let calls = 0;
        const result = await liveEvaluation(
            {
                ...corpus,
                cases: observations.map(({ id, expected }) => ({
                    ...corpus.cases[0],
                    id,
                    expected,
                    publication: { kind: "post", content: id === "cached-uncertain" ? "uncertain" : id }
                }))
            },
            { id: "google-test", options: { apiFormat: "google-decisions" } },
            {
                maxRequests: 10,
                maxRequestBytes: 100,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }) => {
                        const { action, attempts } = observations[calls++];
                        if (action)
                            await writeFile(
                                challengeSettings.options.auditLogPath,
                                JSON.stringify({ version: 1, source: "provider", provider: googleProvider, action, attempts }) + "\n"
                            );
                        return { success: action === "approved" };
                    }
                })
            }
        );
        expect(result.predictions).toMatchObject([
            { classifierVerdict: "allow", modelEvaluated: true, providerErrors: 1, providerFailure: false },
            { classifierVerdict: "review", modelEvaluated: true },
            { classifierVerdict: null, modelEvaluated: false, googleDecision: { outcome: "uncertain" } },
            { classifierVerdict: null, modelEvaluated: false, googleDecision: { outcome: "unassessable" } },
            {
                verdict: "error",
                classifierVerdict: null,
                googleDecision: null,
                modelEvaluated: false,
                providerErrors: 1,
                providerFailure: true
            },
            {
                verdict: "error",
                classifierVerdict: null,
                googleDecision: null,
                modelEvaluated: false,
                providerErrors: 0,
                providerFailure: true
            },
            {
                classifierVerdict: null,
                googleDecision: result.predictions[2].googleDecision,
                modelEvaluated: false,
                memoryCacheHit: true,
                providerRequests: 0
            }
        ]);
        expect(result.predictions[3].googleDecision).toEqual({
            outcome: "unassessable",
            reviewProbability: 0.99,
            ruleViolationProbabilities: [0.99],
            mediaAssessableProbability: 0.1,
            maxReviewProbability: 0.05
        });
        const totals = {
            routing: { correct: 4, falseAllows: 0, falseReviews: 1, errors: 2, missing: 0 },
            classifier: {
                evaluatedResponses: 4,
                confidentDecisions: 2,
                coverage: 2 / 7,
                correct: 2,
                falseAllows: 0,
                falseReviews: 0,
                abstentions: 3,
                uncertain: 2,
                unassessable: 1
            },
            providerErrors: 2,
            providerFailureCases: 2,
            mediaInspectionUnavailable: 0
        };
        expect(result.comparison).toMatchObject(totals);
        expect(result.comparison.metricsByProvenance.synthetic).toMatchObject(totals);
        expect(JSON.stringify(result)).not.toContain("PRIVATE");
    });
    it("requires affirmative classification evidence when comparing saved observations", () => {
        const id = corpus.cases[0].id;
        expect(comparePredictions(corpus, [{ id, verdict: "allow", modelEvaluated: true }])).toMatchObject({
            routing: { correct: 1 },
            classifier: { confidentDecisions: 0, coverage: 0, correct: 0 }
        });
        expect(() => comparePredictions(corpus, [{ id, verdict: "allow", googleDecision: { outcome: "unknown" } }])).toThrow(
            /Invalid Google evidence/
        );
    });
    it("reuses established review labels for memory-cache duplicates without duplicating usage", async () => {
        const cases = [0, 1].map((index) => ({ ...corpus.cases[0], id: `repeat-${index}`, expected: "review" }));
        let calls = 0;
        const result = await liveEvaluation(
            { ...corpus, cases },
            { id: "repeat", options: {} },
            {
                maxRequests: 2,
                maxRequestBytes: 100,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }) => {
                        if (calls++ === 0)
                            await writeFile(
                                challengeSettings.options.auditLogPath,
                                JSON.stringify({
                                    version: 1,
                                    source: "provider",
                                    action: "queued_for_review",
                                    provider,
                                    attempts: [attempt]
                                }) + "\n"
                            );
                        return { success: false };
                    }
                })
            }
        );
        expect(result.comparison).toMatchObject({ correct: 2, errors: 0 });
        expect(result.usage.providers[0].requests).toBe(1);
    });
    it("keeps gallery identities distinct while ignoring object key order for cache observations", async () => {
        const galleries = [
            [{ url: "https://media.example/1.jpg", htmlTagName: "img" }],
            [{ htmlTagName: "img", url: "https://media.example/1.jpg" }],
            [{ url: "https://media.example/2.jpg", htmlTagName: "img" }]
        ];
        let calls = 0;
        const result = await liveEvaluation(
            {
                ...corpus,
                cases: galleries.map((gallery, index) => ({
                    ...corpus.cases[0],
                    id: `gallery-${index}`,
                    expected: "review",
                    publication: { kind: "reply", gallery }
                }))
            },
            { id: "gallery-cache", options: {} },
            {
                maxRequests: 3,
                maxRequestBytes: 100,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }) => {
                        if (calls++ === 0)
                            await writeFile(
                                challengeSettings.options.auditLogPath,
                                JSON.stringify({
                                    version: 1,
                                    source: "provider",
                                    action: "queued_for_review",
                                    provider,
                                    attempts: [attempt]
                                }) + "\n"
                            );
                        return { success: false };
                    }
                })
            }
        );
        expect(result.predictions.map((prediction) => [prediction.verdict, prediction.memoryCacheHit])).toEqual([
            ["review", false],
            ["review", true],
            ["error", false]
        ]);
    });
    it("enforces live request budgets across cascades and removes temporary audit content", async () => {
        const original = globalThis.fetch;
        const fetch = vi.fn(async () => new Response("{}"));
        let path: string | undefined;
        const result = await liveEvaluation(
            corpus,
            { id: "test", options: {} },
            {
                maxRequests: 1,
                maxRequestBytes: 20,
                fetchImpl: fetch,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }: { challengeSettings: { options: { auditLogPath: string } } }) => {
                        path = challengeSettings.options.auditLogPath;
                        await globalThis.fetch("https://provider.example", { body: "x", method: "POST" });
                        await expect(globalThis.fetch("https://provider.example", { body: "x", method: "POST" })).rejects.toThrow("budget");
                        await writeFile(
                            path,
                            JSON.stringify({
                                version: 1,
                                source: "provider",
                                action: "moderation_error",
                                provider,
                                publication: "PRIVATE_CORPUS_TEXT",
                                attempts: []
                            }) + "\n"
                        );
                        return { success: false, error: "PRIVATE_ERROR" };
                    }
                })
            }
        );
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ requests: 1, budgetExceeded: true, comparison: { errors: 1 } });
        expect(JSON.stringify(result)).not.toContain("PRIVATE");
        expect(globalThis.fetch).toBe(original);
        await expect(readFile(path!)).rejects.toThrow();
    });
    it("exports sanitized Jev observations and charges memory-cache reuse only once", async () => {
        let calls = 0;
        const result = await liveEvaluation(
            { ...corpus, cases: [0, 1].map((i) => ({ ...corpus.cases[0], id: `case-${i}` })) },
            { id: "jev-test", options: { jevModel: "jev-1.13.0" } },
            {
                maxRequests: 2,
                maxRequestBytes: 100,
                rates,
                factory: () => ({
                    getChallenge: async ({ challengeSettings }) => {
                        if (calls++ === 0)
                            await writeFile(
                                challengeSettings.options.auditLogPath,
                                JSON.stringify({
                                    version: 1,
                                    source: "provider",
                                    action: "approved",
                                    provider: { ...provider, stage: "jev" },
                                    publication: "PRIVATE_PUBLICATION",
                                    attempts: [
                                        {
                                            ...attempt,
                                            stage: "jev",
                                            rawError: "PRIVATE_ERROR",
                                            jevDecision: {
                                                reviewProbability: 0.01,
                                                confidence: 0.98,
                                                maxReviewProbability: 0.05,
                                                wouldAutoAllow: true
                                            }
                                        }
                                    ]
                                }) + "\n"
                            );
                        return { success: true };
                    }
                })
            }
        );
        expect(result.predictions[0]).toMatchObject({
            verdict: "allow",
            escalated: false,
            memoryCacheHit: false,
            jev: { reviewProbability: 0.01, wouldAutoAllow: true }
        });
        expect(result.predictions[0].estimatedCostUsd).toBeCloseTo(0.00142);
        expect(result.predictions[1]).toMatchObject({
            verdict: "allow",
            memoryCacheHit: true,
            estimatedCostUsd: 0,
            jev: result.predictions[0].jev
        });
        expect(result.comparison.metricsByProvenance.synthetic.costUsd.total).toBeCloseTo(0.00142);
        expect(result.usage.providers[0].requests).toBe(1);
        expect(JSON.stringify(result)).not.toContain("PRIVATE");
    });
});

describe("blind media metadata evaluation", () => {
    it("downloads the original URL and preserves its audited bytes and policy while masking the provider text", async () => {
        const baseline = await runMediaEvaluation();
        const blinded = await runMediaEvaluation({ blindMediaMetadata: true });
        expect(baseline.fetch).toHaveBeenCalledTimes(1);
        expect(blinded.fetch).toHaveBeenCalledTimes(1);
        expect(loadMedia).toHaveBeenCalledExactlyOnceWith(mediaLink.split("#")[0], expect.any(Object));
        expect(blinded.fetch.mock.calls[0][0]).toBe(googleEndpoint);

        const originalBody = baseline.fetch.mock.calls[0][1].body as string;
        const sentBody = blinded.fetch.mock.calls[0][1].body as string;
        const original = JSON.parse(originalBody);
        const sent = JSON.parse(sentBody);
        const originalPayload = JSON.parse(original.input[0].text);
        expect(originalPayload.publication.link).toMatchObject({
            url: mediaLink,
            domain: "source.example",
            path: "/2025/08/12/revealing-filename.png",
            dateHint: { date: "2025-08-12" }
        });
        expect(JSON.parse(sent.input[0].text)).toEqual({
            ...originalPayload,
            publication: {
                ...originalPayload.publication,
                link: { url: "https://media.invalid/asset", domain: "media.invalid", path: "/asset", htmlTagName: "img" }
            }
        });
        for (const clue of ["source.example", "2025-08-12", "/2025/08/12/", "revealing-filename.png", "label=private", "#hint"])
            expect(sent.input[0].text).not.toContain(clue);
        expect({ ...sent, input: [original.input[0], ...sent.input.slice(1)] }).toEqual(original);
        expect(sent.input[1]).toEqual({ type: "image", mime_type: inlineAsset.mimeType, data: inlineAsset.data });
        expect(blinded.report.predictions[0]).toMatchObject({
            verdict: "allow",
            media: [{ sha256: inlineAsset.sha256, mimeType: inlineAsset.mimeType, byteLength: inlineAsset.byteLength }]
        });
        expect(blinded.report).toMatchObject({
            requests: 1,
            requestBytes: Buffer.byteLength(sentBody),
            mediaMetadataExperiment: { version: 1, requestBodyHashes: [shaOfBytes(sentBody)] }
        });
        expect(blinded.report.profileSha256).not.toBe(baseline.report.profileSha256);
        expect(baseline.report).not.toHaveProperty("mediaMetadataExperiment");
        expect(JSON.stringify(blinded.report)).not.toContain("revealing-filename.png");
    });

    it("enforces the byte limit against the transmitted request", async () => {
        const baseline = await runMediaEvaluation();
        const { report } = await runMediaEvaluation({ blindMediaMetadata: true });
        expect(report.requestBytes).toBeLessThan(baseline.report.requestBytes);
        const exact = await runMediaEvaluation({ blindMediaMetadata: true, maxRequestBytes: report.requestBytes });
        expect(exact.fetch).toHaveBeenCalledTimes(1);
        expect(exact.report).toMatchObject({ requests: 1, requestBytes: report.requestBytes, budgetExceeded: false });
        const over = await runMediaEvaluation({ blindMediaMetadata: true, maxRequestBytes: report.requestBytes - 1 });
        expect(over.fetch).not.toHaveBeenCalled();
        expect(over.report).toMatchObject({
            requests: 0,
            requestBytes: 0,
            budgetExceeded: true,
            mediaMetadataExperiment: { requestBodyHashes: [] },
            comparison: { errors: 1 }
        });
    });

    it("rejects incompatible profiles and cases before instantiating the runtime", async () => {
        const factory = vi.fn();
        const fetch = vi.fn();
        const options = { ...mediaRunOptions, blindMediaMetadata: true, factory, fetchImpl: fetch };
        for (const profileOptions of [
            { apiFormat: "responses", inspectMedia: "true" },
            { apiFormat: "google-decisions", inspectMedia: "false" },
            { apiFormat: "google-decisions", inspectMedia: "true", apiUrl: "https://other.example" },
            { triageApiFormat: "google-decisions", inspectMedia: "true" },
            // The fetch guard would block the Responses reviewer that text-path escalation reaches.
            { apiFormat: "responses", triageApiFormat: "google-decisions", triageModel: "gemini-decision-1", inspectMedia: "true" },
            { apiFormat: "google-decisions", triageApiFormat: "responses", triageModel: "gpt-5-mini", inspectMedia: "true" },
            { apiFormat: "google-decisions", inspectMedia: "true", jevMode: "triage" }
        ])
            await expect(liveEvaluation(mediaCorpus, { ...mediaProfile, options: profileOptions }, options)).rejects.toThrow(
                /requires Google Decisions/
            );
        for (const publication of [
            { ...mediaPublication, link: "https://" },
            { ...mediaPublication, link: undefined },
            { ...mediaPublication, content: mediaLink },
            { ...mediaPublication, title: "Revealing filename" },
            { ...mediaPublication, timestamp: 1 },
            { ...mediaPublication, linkHtmlTagName: "img " },
            { ...mediaPublication, gallery: [] },
            { kind: "commentEdit", content: "Changed text" }
        ]) {
            const cases = [...mediaCorpus.cases, { ...mediaCorpus.cases[0], id: "invalid", publication }];
            await expect(liveEvaluation({ ...mediaCorpus, cases }, mediaProfile, options)).rejects.toThrow(/one HTTPS primary link/);
        }
        expect(factory).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
        await expect(evaluationMain(["--blind-media-metadata"])).rejects.toThrow("Live settings require --live");
    });

    it("rejects provider requests with no inline media or a different endpoint without sending the body", async () => {
        const body = JSON.stringify({ input: [{ type: "text", text: JSON.stringify({ publication: { link: { url: mediaLink } } }) }] });
        const fetch = vi.fn();
        const report = await liveEvaluation(mediaCorpus, mediaProfile, {
            ...mediaRunOptions,
            blindMediaMetadata: true,
            fetchImpl: fetch,
            factory: () => ({
                getChallenge: async () => {
                    await expect(globalThis.fetch(googleEndpoint, { method: "POST", body })).rejects.toThrow("one inline Google Decisions");
                    await expect(globalThis.fetch("https://other.example", { method: "POST", body })).rejects.toThrow(
                        "only Google Decisions"
                    );
                    return { success: false };
                }
            })
        });
        expect(fetch).not.toHaveBeenCalled();
        expect(report).toMatchObject({ requests: 0, requestBytes: 0, mediaMetadataExperiment: { requestBodyHashes: [] } });
    });
});
