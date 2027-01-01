import { z } from "zod";
import { GOOGLE_DECISIONS_API_URL, GOOGLE_DECISIONS_MODEL } from "./google-decisions.js";

export const DEFAULT_API_URL = "https://api.openai.com/v1/responses";
export const DEFAULT_JEV_API_URL = "https://api.typesafe.ai/v1/systemone";
export const DEFAULT_JEV_MODEL = "jev-1.13.0";
export const DEFAULT_MODEL = "gpt-5.4-nano";
export const DEFAULT_CACHE_PATH = "~/.bitsocial-ai-moderation-cache.json";
export const DEFAULT_AUDIT_LOG_PATH = "~/.bitsocial-ai-moderation-audit.jsonl";
export const DEFAULT_ERROR = "Rejected by Bitsocial AI moderation.";

export const BranchSchema = z.enum(["allow", "review"]);
export const ApiFormatSchema = z.enum(["responses", "chat-completions", "google-decisions"]);
export const ReasoningEffortSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);

export const ModelVerdictSchema = z
    .object({
        verdict: BranchSchema,
        reason: z.string().optional(),
        matchedRuleIndexes: z.array(z.number().int().nonnegative()).optional()
    })
    .strict();

// A Luna still-image second opinion: one completed assistant message holding one text item with only the decision.
export const LunaImageReviewMessageSchema = z.object({
    type: z.literal("message"),
    role: z.literal("assistant"),
    status: z.literal("completed"),
    content: z.tuple([z.object({ type: z.literal("output_text"), text: z.string() })])
});
export const LunaImageDecisionSchema = z.object({ decision: z.enum(["ALLOW", "REVIEW", "UNCERTAIN"]) }).strict();

export type Branch = z.infer<typeof BranchSchema>;
export type ApiFormat = z.infer<typeof ApiFormatSchema>;
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;
export type ModelVerdict = z.infer<typeof ModelVerdictSchema>;

const normalizeUrl = (url: string) => url.replace(/\/+$/, "");

const isHttpUrl = (value: string) => {
    try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
};

const isHttpsUrl = (value: string) => {
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
};

// Google Decisions is left out: it may post or escalate a publication, never hold it.
const BackupReviewerSchema = z
    .object({
        apiUrl: z.url().refine(isHttpUrl).transform(normalizeUrl),
        apiFormat: z.enum(["responses", "chat-completions"]),
        apiKey: z.string().trim().min(1).optional(),
        model: z.string().trim().min(1),
        reasoningEffort: ReasoningEffortSchema.optional()
    })
    .strict()
    .refine(({ apiKey, apiUrl }) => !apiKey || isHttpsUrl(apiUrl));
export type BackupReviewer = z.infer<typeof BackupReviewerSchema>;

export type ParsedOptions = {
    apiUrl: string;
    apiFormat: ApiFormat;
    apiKey?: string;
    model: string;
    fallbackModel?: string;
    reasoningEffort?: ReasoningEffort;
    backupReviewers?: BackupReviewer[];
    triageApiUrl: string;
    triageApiFormat: ApiFormat;
    triageApiKey?: string;
    triageModel?: string;
    triageReasoningEffort?: ReasoningEffort;
    jevMode: "off" | "shadow" | "triage";
    jevApiUrl: string;
    jevApiKey?: string;
    jevModel: string;
    jevMaxReviewProbability: number;
    googleMaxReviewProbability: number;
    inspectMedia: boolean;
    lunaStillImageReview: boolean;
    branch: Branch;
    prompt?: string;
    promptPath?: string;
    promptUrl?: string;
    promptBearerToken?: string;
    cachePath?: string;
    auditLogPath?: string;
    rejectDuplicateMedia: boolean;
    articleMaxAgeHours?: number;
    error: string;
};

type OptionName = keyof ParsedOptions;

type OptionInput = {
    option: OptionName;
    default: string;
};

export const createOptionsSchema = (optionInputs: ReadonlyArray<OptionInput>) => {
    const optionDefaults = optionInputs.reduce(
        (acc, input) => {
            acc[input.option] = input.default;
            return acc;
        },
        {} as Record<OptionName, string>
    );

    const getOptionDefault = (option: OptionName) => optionDefaults[option];

    const resolveOptionString = (value: unknown, option: OptionName) => {
        if (typeof value === "string") {
            const trimmed = value.trim();
            return trimmed ? trimmed : getOptionDefault(option);
        }
        if (value === undefined || value === null) {
            return getOptionDefault(option);
        }
        return value;
    };

    const resolveOptionalOptionString = (
        value: unknown,
        option: OptionName,
        { emptyStringDisablesDefault = false }: { emptyStringDisablesDefault?: boolean } = {}
    ) => {
        if (emptyStringDisablesDefault && typeof value === "string" && value.trim() === "") {
            return undefined;
        }
        const resolved = resolveOptionString(value, option);
        if (typeof resolved !== "string") return resolved;
        const trimmed = resolved.trim();
        return trimmed ? trimmed : undefined;
    };

    const resolveOptionBoolean = (value: unknown, option: OptionName) => {
        const resolved = resolveOptionString(value, option);
        if (typeof resolved === "boolean") return resolved;
        if (typeof resolved !== "string") return resolved;

        const normalized = resolved.trim().toLowerCase();
        if (normalized === "true") return true;
        if (normalized === "false") return false;
        return resolved;
    };

    const schema: z.ZodType<ParsedOptions> = z.preprocess(
        (value) => {
            if (!value || typeof value !== "object") return {};
            const input = { ...value } as Record<string, unknown>;
            const isGoogle = (format: unknown) => typeof format === "string" && format.trim().toLowerCase() === "google-decisions";
            const isEmpty = (option: unknown) => option === undefined || option === null || (typeof option === "string" && !option.trim());
            // Compare as the fields normalize them, so a trailing slash or padding still counts as the legacy default.
            const isDefaultUrl = (option: unknown) =>
                isEmpty(option) || (typeof option === "string" && normalizeUrl(option.trim()) === DEFAULT_API_URL);
            const isDefaultModel = (option: unknown) => isEmpty(option) || (typeof option === "string" && option.trim() === DEFAULT_MODEL);
            if (isGoogle(input.apiFormat)) {
                if (isDefaultUrl(input.apiUrl)) input.apiUrl = GOOGLE_DECISIONS_API_URL;
                if (isDefaultModel(input.model)) input.model = GOOGLE_DECISIONS_MODEL;
            }
            if (isGoogle(input.triageApiFormat) && isDefaultUrl(input.triageApiUrl)) input.triageApiUrl = GOOGLE_DECISIONS_API_URL;
            return input;
        },
        z
            .object({
                apiUrl: z.preprocess(
                    (value) => {
                        const resolved = resolveOptionString(value, "apiUrl");
                        return typeof resolved === "string" ? normalizeUrl(resolved) : resolved;
                    },
                    z.url().refine(isHttpUrl, {
                        message: "API URL must use http or https"
                    })
                ),
                apiFormat: z.preprocess((value) => {
                    const resolved = resolveOptionString(value, "apiFormat");
                    return typeof resolved === "string" ? resolved.trim().toLowerCase() : resolved;
                }, ApiFormatSchema),
                apiKey: z.preprocess((value) => resolveOptionalOptionString(value, "apiKey"), z.string().optional()),
                model: z.preprocess((value) => resolveOptionString(value, "model"), z.string().min(1)),
                fallbackModel: z.preprocess((value) => resolveOptionalOptionString(value, "fallbackModel"), z.string().optional()),
                reasoningEffort: z.preprocess(
                    (value) => resolveOptionalOptionString(value, "reasoningEffort"),
                    ReasoningEffortSchema.optional()
                ),
                backupReviewers: z.preprocess(
                    (value) => {
                        const resolved = resolveOptionalOptionString(value, "backupReviewers");
                        if (typeof resolved !== "string") return resolved;
                        try {
                            return JSON.parse(resolved) as unknown;
                        } catch {
                            return null;
                        }
                    },
                    // One fixed message: this option holds keys, and validation errors reach the publisher.
                    z
                        .unknown()
                        .transform((value, context) => {
                            if (value === undefined) return undefined;
                            const parsed = z.array(BackupReviewerSchema).max(5).safeParse(value);
                            if (parsed.success) return parsed.data;
                            context.addIssue({
                                code: "custom",
                                message:
                                    "backupReviewers must be a JSON array of up to 5 providers with apiUrl (https when a key is set), apiFormat (responses or chat-completions), model, and optional apiKey and reasoningEffort"
                            });
                            return z.NEVER;
                        })
                        .optional()
                ),
                triageApiUrl: z.preprocess(
                    (value) => {
                        const resolved = resolveOptionString(value, "triageApiUrl");
                        return typeof resolved === "string" ? normalizeUrl(resolved) : resolved;
                    },
                    z.url().refine(isHttpUrl, {
                        message: "Triage API URL must use http or https"
                    })
                ),
                triageApiFormat: z.preprocess((value) => {
                    const resolved = resolveOptionString(value, "triageApiFormat");
                    return typeof resolved === "string" ? resolved.trim().toLowerCase() : resolved;
                }, ApiFormatSchema),
                triageApiKey: z.preprocess((value) => resolveOptionalOptionString(value, "triageApiKey"), z.string().optional()),
                triageModel: z.preprocess((value) => resolveOptionalOptionString(value, "triageModel"), z.string().optional()),
                triageReasoningEffort: z.preprocess(
                    (value) => resolveOptionalOptionString(value, "triageReasoningEffort"),
                    ReasoningEffortSchema.optional()
                ),
                jevMode: z.preprocess((value) => resolveOptionString(value, "jevMode"), z.enum(["off", "shadow", "triage"])),
                jevApiUrl: z.preprocess(
                    (value) => {
                        const resolved = resolveOptionString(value, "jevApiUrl");
                        return typeof resolved === "string" ? normalizeUrl(resolved) : resolved;
                    },
                    z.url().refine(isHttpsUrl, { message: "Jev API URL must use https" })
                ),
                jevApiKey: z.preprocess((value) => resolveOptionalOptionString(value, "jevApiKey"), z.string().optional()),
                jevModel: z.preprocess((value) => resolveOptionString(value, "jevModel"), z.string().min(1)),
                jevMaxReviewProbability: z.preprocess((value) => {
                    const resolved = resolveOptionString(value, "jevMaxReviewProbability");
                    return typeof resolved === "string" ? Number(resolved) : resolved;
                }, z.number().finite().min(0).lt(0.5)),
                googleMaxReviewProbability: z.preprocess((value) => {
                    const resolved = resolveOptionString(value, "googleMaxReviewProbability");
                    return typeof resolved === "string" ? Number(resolved) : resolved;
                }, z.number().finite().min(0.01).lt(0.5)),
                lunaStillImageReview: z.preprocess((value) => resolveOptionBoolean(value, "lunaStillImageReview"), z.boolean()),
                inspectMedia: z.preprocess((value) => resolveOptionBoolean(value, "inspectMedia"), z.boolean()),
                branch: z.preprocess((value) => {
                    const resolved = resolveOptionString(value, "branch");
                    return typeof resolved === "string" ? resolved.trim().toLowerCase() : resolved;
                }, BranchSchema),
                prompt: z.preprocess((value) => resolveOptionalOptionString(value, "prompt"), z.string().optional()),
                promptPath: z.preprocess((value) => resolveOptionalOptionString(value, "promptPath"), z.string().optional()),
                promptUrl: z.preprocess(
                    (value) => {
                        const resolved = resolveOptionalOptionString(value, "promptUrl");
                        return typeof resolved === "string" ? normalizeUrl(resolved) : resolved;
                    },
                    z
                        .url()
                        .refine(isHttpsUrl, {
                            message: "Prompt URL must use https"
                        })
                        .optional()
                ),
                promptBearerToken: z.preprocess((value) => resolveOptionalOptionString(value, "promptBearerToken"), z.string().optional()),
                cachePath: z.preprocess(
                    (value) => resolveOptionalOptionString(value, "cachePath", { emptyStringDisablesDefault: true }),
                    z.string().optional()
                ),
                auditLogPath: z.preprocess(
                    (value) => resolveOptionalOptionString(value, "auditLogPath", { emptyStringDisablesDefault: true }),
                    z.string().optional()
                ),
                articleMaxAgeHours: z.preprocess((value) => {
                    const resolved = resolveOptionalOptionString(value, "articleMaxAgeHours");
                    return typeof resolved === "string" ? Number(resolved) : resolved;
                }, z.number().finite().positive().max(876_000).optional()),
                rejectDuplicateMedia: z.preprocess((value) => resolveOptionBoolean(value, "rejectDuplicateMedia"), z.boolean()),
                error: z.preprocess((value) => resolveOptionString(value, "error"), z.string())
            })
            .superRefine((options, context) => {
                const googlePrimary = options.apiFormat === "google-decisions";
                const googleTriage = options.triageApiFormat === "google-decisions" && Boolean(options.triageModel);
                if (
                    options.lunaStillImageReview &&
                    !(
                        options.inspectMedia &&
                        googlePrimary &&
                        options.triageApiFormat === "responses" &&
                        options.triageApiUrl === DEFAULT_API_URL &&
                        options.triageModel === "gpt-6-luna" &&
                        options.triageApiKey
                    )
                ) {
                    context.addIssue({
                        code: "custom",
                        path: ["lunaStillImageReview"],
                        message:
                            "Still image second opinions require Google media inspection and authenticated gpt-6-luna triage on the official OpenAI Responses endpoint"
                    });
                }
                if (options.inspectMedia && !googlePrimary && !googleTriage) {
                    context.addIssue({
                        code: "custom",
                        path: ["inspectMedia"],
                        message: "Media inspection requires a Google Decisions primary or triage provider"
                    });
                }
                for (const [enabled, key, endpoint, reasoning] of [
                    [googlePrimary, "apiKey", "apiUrl", "reasoningEffort"],
                    [googleTriage, "triageApiKey", "triageApiUrl", "triageReasoningEffort"]
                ] as const) {
                    if (!enabled) continue;
                    if (options[endpoint] !== GOOGLE_DECISIONS_API_URL)
                        context.addIssue({
                            code: "custom",
                            path: [endpoint],
                            message: "Google Decisions credentials may only be sent to its official Decisions endpoint"
                        });
                    if (!options[key]) context.addIssue({ code: "custom", path: [key], message: "Google Decisions requires an API key" });
                    if (!isHttpsUrl(options[endpoint]))
                        context.addIssue({ code: "custom", path: [endpoint], message: "Google Decisions requires HTTPS" });
                    if (options[reasoning])
                        context.addIssue({
                            code: "custom",
                            path: [reasoning],
                            message: "Google Decisions does not support reasoning effort"
                        });
                }
                if (googlePrimary && options.backupReviewers?.length) {
                    context.addIssue({
                        code: "custom",
                        path: ["backupReviewers"],
                        message: "Backup reviewers require a primary model that is not Google Decisions"
                    });
                }
                if (options.jevMode !== "off" && !options.jevApiKey) {
                    context.addIssue({ code: "custom", path: ["jevApiKey"], message: "Jev API key is required when Jev is enabled" });
                }
                if (options.jevMode === "shadow" && !options.auditLogPath) {
                    context.addIssue({ code: "custom", path: ["auditLogPath"], message: "Shadow mode requires an audit log path" });
                }
                if (options.apiKey && !isHttpsUrl(options.apiUrl)) {
                    context.addIssue({
                        code: "custom",
                        path: ["apiUrl"],
                        message: "API URL must use https when an API key is configured"
                    });
                }
                if (options.triageApiKey && !isHttpsUrl(options.triageApiUrl)) {
                    context.addIssue({
                        code: "custom",
                        path: ["triageApiUrl"],
                        message: "Triage API URL must use https when a triage API key is configured"
                    });
                }
            })
    );

    return schema;
};
