[![Coverage](https://img.shields.io/endpoint?url=https://bitsocialnet.github.io/ai-moderation-challenge/badges/coverage.json)](https://github.com/bitsocialnet/ai-moderation-challenge/blob/master/scripts/write-coverage-badge.mjs)

# @bitsocial/ai-moderation-challenge

Automatic PKC challenge that evaluates Bitsocial comment content against `community.rules` with an OpenAI-compatible model endpoint and optional TypeSafe Jev triage. The package runs on the community node and does not require a hosted Bitsocial moderation server.

## Installation

```bash
bitsocial challenge install @bitsocial/ai-moderation-challenge
```

## Configuration

Install this challenge twice: one `allow` branch and one `review` branch. The `review` branch uses PKC `pendingApproval` to route rule-breaking comments to the moderator queue, and returns the AI model reason in `commentUpdate.reason` when the installed PKC runtime supports pending-approval metadata.

```js
[
    { name: "@bitsocial/spam-blocker-challenge" },
    {
        name: "@bitsocial/ai-moderation-challenge",
        options: {
            apiUrl: "https://api.x.ai/v1/chat/completions",
            apiFormat: "chat-completions",
            apiKey: "xai-...",
            model: "grok-4.6",
            reasoningEffort: "high",
            triageApiKey: "sk-...",
            triageModel: "gpt-5.6-luna",
            triageReasoningEffort: "none",
            branch: "allow",
            promptUrl: "https://prompt.example.com/v1/prompts/ai-moderation.md",
            promptBearerToken: "shared-secret-token"
        },
        exclude: [{ challenges: [2] }]
    },
    {
        name: "@bitsocial/ai-moderation-challenge",
        options: {
            apiUrl: "https://api.x.ai/v1/chat/completions",
            apiFormat: "chat-completions",
            apiKey: "xai-...",
            model: "grok-4.6",
            reasoningEffort: "high",
            triageApiKey: "sk-...",
            triageModel: "gpt-5.6-luna",
            triageReasoningEffort: "none",
            branch: "review",
            promptUrl: "https://prompt.example.com/v1/prompts/ai-moderation.md",
            promptBearerToken: "shared-secret-token"
        },
        pendingApproval: true,
        exclude: [{ challenges: [1] }]
    }
];
```

Challenge options are private community-node settings in `pkc-js`: nothing in `options` is copied into the public community challenge metadata unless the owner names it in `publicOptions` (see [Settings validation and public options](#settings-validation-and-public-options)). Keep local settings backups private because they can contain provider keys or prompt access tokens.

Production operators should keep the real moderation prompt in a private node-local file referenced by `promptPath`, or in a private HTTPS endpoint referenced by `promptUrl` plus `promptBearerToken`. Do not commit production prompts to public repositories; the built-in prompt is only a public fallback and the challenge emits a warning when it is used.

## Options

| Option                       | Default                                  | Description                                                                                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiUrl`                     | `https://api.openai.com/v1/responses`    | Full OpenAI-compatible endpoint URL                                                                                                                                                                                                                 |
| `apiFormat`                  | `responses`                              | Request/response format: `responses`, `chat-completions`, or `google-decisions`                                                                                                                                                                     |
| `apiKey`                     | none                                     | Private provider API key; leave empty for self-hosted endpoints that do not require one                                                                                                                                                             |
| `model`                      | `gpt-5.4-nano`                           | Model name sent to the provider                                                                                                                                                                                                                     |
| `fallbackModel`              | none                                     | Secondary model used once when the primary model returns HTTP 429                                                                                                                                                                                   |
| `reasoningEffort`            | none                                     | Optional primary-model reasoning effort: `none`, `low`, `medium`, `high`, `xhigh`, or `max`                                                                                                                                                         |
| `backupReviewers`            | none                                     | Private JSON array of up to 5 providers asked in order when the primary model fails or refuses to assess a publication; see [Backup reviewers](#backup-reviewers)                                                                                   |
| `triageApiUrl`               | `https://api.openai.com/v1/responses`    | Full endpoint URL for the optional first-pass triage model                                                                                                                                                                                          |
| `triageApiFormat`            | `responses`                              | Triage request/response format: `responses`, `chat-completions`, or `google-decisions`                                                                                                                                                              |
| `triageApiKey`               | none                                     | Private triage-provider API key                                                                                                                                                                                                                     |
| `triageModel`                | none                                     | Optional first-pass model; setting it enables the two-stage cascade                                                                                                                                                                                 |
| `triageReasoningEffort`      | none                                     | Optional triage-model reasoning effort: `none`, `low`, `medium`, `high`, `xhigh`, or `max`                                                                                                                                                          |
| `jevMode`                    | `off`                                    | `off`, non-blocking `shadow`, or confidence-gated `triage` before the existing cascade                                                                                                                                                              |
| `jevApiUrl`                  | `https://api.typesafe.ai/v1/systemone`   | HTTPS TypeSafe evaluation endpoint                                                                                                                                                                                                                  |
| `jevApiKey`                  | none                                     | Private TypeSafe key; required when Jev is enabled                                                                                                                                                                                                  |
| `jevModel`                   | `jev-1.13.0`                             | Pinned Jev model; an unexpected returned version falls back to the existing cascade                                                                                                                                                                 |
| `jevMaxReviewProbability`    | `0.05`                                   | Maximum review probability for a Jev `allow` to finish triage; must be at least 0 and below 0.5                                                                                                                                                     |
| `inspectMedia`               | `false`                                  | Opt in to bounded direct-media inspection with a configured Google Decisions provider; unassessed media requires review                                                                                                                             |
| `googleMaxReviewProbability` | `0.05`                                   | Maximum violation probability for a confident Google approval, and the media-assessability bar; scores above it still post unless a violation is likely (above 0.5); must be at least 0.01 and below 0.5; experimental, not an error-rate guarantee |
| `branch`                     | `allow`                                  | Branch mode: `allow` or `review`                                                                                                                                                                                                                    |
| `prompt`                     | built-in prompt                          | Private inline system prompt text                                                                                                                                                                                                                   |
| `promptPath`                 | none                                     | Private file path for a system prompt on the community node; `~` expands to the home directory                                                                                                                                                      |
| `promptUrl`                  | none                                     | Private HTTPS URL for a remotely hosted system prompt                                                                                                                                                                                               |
| `promptBearerToken`          | none                                     | Private bearer token sent only when fetching `promptUrl`                                                                                                                                                                                            |
| `cachePath`                  | `~/.bitsocial-ai-moderation-cache.json`  | Private JSON verdict cache path; set to an empty string to disable persistent caching                                                                                                                                                               |
| `auditLogPath`               | `~/.bitsocial-ai-moderation-audit.jsonl` | Private JSONL verdict audit log path; set to an empty string to disable audit logging                                                                                                                                                               |
| `articleMaxAgeHours`         | disabled                                 | Optional deterministic age limit for top-level non-media links; uses URL-path day hints and submission time                                                                                                                                         |
| `rejectDuplicateMedia`       | `false`                                  | Reject top-level posts that reuse an image, video, or audio URL from a non-archived post in the same community                                                                                                                                      |
| `error`                      | `Rejected by Bitsocial AI moderation.`   | Error shown when content edits are rejected or moderation is unavailable for an edit                                                                                                                                                                |

Prompt source precedence is `prompt` > `promptPath` > `promptUrl` > built-in fallback. If multiple private prompt sources are configured, the challenge uses the highest-precedence source and emits a warning about the ignored source.

Remote prompts must use HTTPS. When `promptBearerToken` is set, it is sent as an `Authorization: Bearer ...` header rather than in the URL. Prefer `.md` or `text/markdown` for human-maintained prompts and `.txt` or `text/plain` for plain text prompts; the model only receives the fetched text, so the file extension itself does not change model behavior.

For providers exposing the chat-completions API shape, set both `apiFormat` and `apiUrl`:

```js
{
    name: "@bitsocial/ai-moderation-challenge",
    options: {
        branch: "allow",
        apiFormat: "chat-completions",
        apiUrl: "https://provider.example/v1/chat/completions",
        apiKey: "provider-key",
        model: "provider-model",
        reasoningEffort: "high"
    }
}
```

OpenAI-compatible APIs are a practical compatibility convention, not a formal open standard. Test custom providers before enabling the challenge on live communities.
Provider API keys are only sent to HTTPS endpoints. Keyless HTTP endpoints remain available for trusted local or self-hosted deployments.

To enable 5chan-style exact-media rejection, set `rejectDuplicateMedia: "true"` on both the `allow` and `review` challenge entries. PKC challenge option values are strings; leaving this option unset preserves the default and does not perform the deterministic hard-rejection check.

## Optional Jev triage

Keep the existing Luna and Grok configuration. Add the same Jev options to both AI challenge branches:

```js
{
    jevMode: "shadow",
    jevApiKey: "your-private-typesafe-key",
    jevModel: "jev-1.13.0",
    jevMaxReviewProbability: "0.05"
}
```

`off` is the default and makes no Jev requests. `shadow` starts one Jev request alongside the existing cascade on each cache miss. Its result never changes publication or moderation outcomes, and the posting path does not wait for it. Shadow mode requires audit logging. A separate `${auditLogPath}.jev-shadow.jsonl` file records the Jev decision/probability, whether it would have allowed, the final baseline verdict or failure, correlation hashes, timing, and usage. These advisory entries never enter the normal mod-log publisher's input. Writes are best effort; a process stopped before the background comparison finishes can lose that observation. Cache hits issue no shadow request.

After evaluating disagreements and cost on representative traffic, explicitly set `jevMode: "triage"` to enable early approvals. A schema-valid Jev `allow` with review probability at or below the threshold finishes moderation. Every other result, including a Jev `review`, uncertainty, invalid response, unexpected pinned model, or provider failure, continues through the existing Luna-to-Grok cascade. Jev never independently queues a publication or invents a free-text review reason. If Luna is not configured, these cases go directly to the configured reviewer. The existing branch, edit, and provider-failure rules still apply.

Jev requests have a two-second deadline covering headers and body. The threshold is an experimental operating choice, not a guaranteed error rate. Start with shadow mode, adjudicate disagreements, and measure false approvals and escalation rates before enabling decisions. Pin a version while selecting a threshold; explicitly choosing `jev-latest` or `jev-preview` permits the provider alias to change versions. Jev mode, endpoint, model, and threshold participate in cache identity, so changing them cannot reuse a verdict under a different decision policy. Credentials never enter the cache.

The [TypeSafe API](https://docs.typesafe.ai/api) receives the same normalized policy, user instructions, community context, and publication fields as the existing providers. Publication text remains untrusted data. Jev never receives fetched media; when `inspectMedia` is enabled, publications with links that clients show as media instead use the Google media path described below. Ordinary page links in post text stay on the text path, so Jev can still receive those publications.

### Provider usage and latency

Fresh final audit entries include an `attempts` array for every actual decision-provider request, including first-pass reviews, invalid verdicts, timeouts, 429 attempts, and fallback retries. Each attempt records stage, requested/returned model when available, host, format, start time, elapsed milliseconds, status, and reported token usage. Jev triage attempts also record the review probability, confidence, configured threshold, and eligibility for early approval. Cache-hit entries omit attempts so they cannot be mistaken for new provider usage. Shadow Jev attempts appear only in the separate shadow file.

Usage fields are `inputTokens`, `outputTokens`, `cachedInputTokens`, `cacheWriteInputTokens`, and `reasoningTokens` when the provider supplies valid values. Missing usage is unknown, not zero. Reasoning is preserved separately: providers differ in whether it is included in output/completion counts, so do not blindly add it or infer a dollar bill from these fields. Prices are not hardcoded. HTTP errors record the status without copying provider bodies that could echo private content. The mod-log publisher retains its existing public fields and does not publish attempt telemetry.

## Google Decisions and media inspection

Google Decisions is an opt-in provider format. To evaluate it as the primary provider, apply these options to both existing AI challenge branches, retaining `branch: "allow"` and `branch: "review"` with `pendingApproval: true` on the review branch:

```js
{
    apiFormat: "google-decisions",
    apiUrl: "https://generativelanguage.googleapis.com/v1beta/decisions",
    model: "gemini-decision-1",
    apiKey: process.env.GEMINI_API_KEY, // resolved privately by the node's configuration code
    inspectMedia: "true",
    googleMaxReviewProbability: "0.05",
    jevMode: "off"
}
```

Remove existing `jevApiKey`, all `triage*` options, `fallbackModel`, and `reasoningEffort` when testing this primary-only configuration. Keep both branches otherwise identical, preserve their reciprocal `exclude.challenges` references, and retain the private prompt and deterministic moderation options. Selecting the Google primary format supplies the Google endpoint and model defaults if omitted or still set to the package's original defaults. Other retained endpoints are rejected: Google credentials may only go to the official Decisions endpoint, using `x-goog-api-key`. Google Decisions does not support reasoning-effort settings. A Google review branch must explicitly set `pendingApproval: true`; invalid settings fail before a provider call.

To keep Jev for text, use Google as the primary provider, set `jevMode: "triage"`, and supply Jev's private credential and pinned model. A confident Jev approval finishes a text-only request. Google handles the remaining text and all inspectable media. Both branches need the same provider settings. The [hybrid evaluation profile](evaluations/jev-google-decisions-media-profile.json) uses the experimental Google threshold of 0.10.

Alternatively, set `triageApiFormat: "google-decisions"`, `triageModel: "gemini-decision-1"`, and `triageApiKey` to keep the current primary reviewer as the only model that can hold a post. Google then posts media it finds no likely violation in, and sends everything else to the primary reviewer: likely violations, unassessable media, safety blocks and Google errors. The reviewer gets the text, the rules, Google's result as an unproven hint, and the media itself, and is told to hold only clear violations. It must accept image input (PNG, JPEG and WebP); GIFs are sampled into up to eight PNG frames. Video, audio and PDF files go to the first [backup reviewer](#backup-reviewers) on Google's API (`generativelanguage.googleapis.com`), which opens them; other reviewers are skipped for those posts. If no reviewer opens a file (no such backup is configured, it failed, or the file is an animated PNG or WebP), a new comment's text and other media are judged without it, and the audit entry lists it in `uninspectedMedia`. The post is still held with a "could not be checked" reason when Google reported a likely violation, refused the file or was unavailable, or when a GIF is damaged or too large to decode, and edits are rejected.

With a Google primary, Google is the only judge of media, and safety blocks or errors never fall back to a text-only Jev/Luna approval. In both setups Google reports a likely violation only when a violation is more likely than not (above 0.5 overall or for any rule) or the media cannot be assessed (without a likely violation, this still only asks the reviewer); uncertain results in between post, and the board's moderators handle them. When Google is the text triage stage, an uncertain approval escalates to the reviewer first. Google returns probabilities; code supplies bounded review reasons and links the community rules it finds likely violated. These probabilities and thresholds require evaluation on the intended traffic.

`inspectMedia` defaults to `false`. When enabled, it covers what clients render as media: gallery items, an attached link that 5chan, Seedit or the community's thumbnail fetch shows as a file, and links in content that 5chan shows as files, including replies and content edits. The URL decides this, as it does in those clients; `linkHtmlTagName` is ignored. Downloads require public HTTPS, validated and pinned DNS, and matching supported MIME/signature data. Limits are 20 unique URLs, 15 MiB total bytes, 10 seconds per download, 20 seconds for the download phase, and four concurrent media evaluations per process (including provider time). Saturation requires review. A download that times out, breaks off, or gets an unsuccessful response is tried again if the 20 seconds allow. If it still fails, a new comment's text and other media are judged without it, and the audit entry lists it under `uninspectedMedia`; a comment is not held only because a host was slow or down. Files that were never tried because the time ran out still require review, and edits are still rejected. This means a host that serves readers but not the node can avoid inspection, so moderators remain the backstop. PNG, JPEG, GIF, WebP, MP4, WebM, WAV, MP3, Ogg audio, and PDF are supported. These are transport/format checks, not full decoding or exhaustive video-frame inspection.

For a second opinion on still images that Google holds without a clear violation (unassessable, or likely but below the confident threshold), set `lunaStillImageReview: "true"` with Google primary, media inspection enabled, and authenticated `gpt-6-luna` triage on the OpenAI Responses endpoint. Luna receives the publication, board policy and all acquired images. Only a completed, explicit Luna approval clears the Google hold. Clear Google violations and safety blocks go directly to review. Animation, mixed media, PDFs, missing media and provider errors retain their existing handling.

When a Google primary returns a documented input safety block, new posts and replies go to the moderator queue with the provider safety reason. A Google triage block goes to the primary reviewer instead, for text and media. The audit records only the recognized code, and the evaluator counts the hold separately from board-rule detections and service errors. Content edits requiring review are rejected. Boards that allow nudity may still see these provider holds.

Links to the video and social sites that 5chan and Seedit embed (YouTube, BitChute, Reddit, X and others) and ordinary page links in post text are moderated as text; their players and previews come from those sites. An attached link to any other web page requires manual review, because clients show its preview image and pages are not crawled. Media links that serve HTML, redirected URLs, unsupported formats, files over the size limit, crossposts, and ambiguous Markdown destinations also require review, and the queue reason names the host and the failure. A new comment is routed through the existing pending-approval branch; a content edit requiring review is rejected. Existing flag-only edit handling is unchanged. The board's explicit `community.rules` determine what is prohibited; this setting does not turn `safeForWork` metadata into a new rule.

For each new PKC request, the challenge downloads media before consulting the verdict cache. Both branches of that request share the inspection when their evaluation settings match. Actual media hashes participate in cache identity. A cached approval cannot clear changed or unavailable bytes at the same URL. The audit records hashes, MIME types, byte counts, and bounded decision probabilities, never fetched bytes. Remote servers can serve different bytes to readers or change media after publication; this is admission-time inspection, not continuous monitoring or content pinning.

See [Google media evaluation](docs/google-decisions-evaluation.md) for the public/synthetic benchmark, limitations, and reproducible commands. Production configuration is not changed by installing this code.

## Settings validation and public options

This package requires `pkc-js` 0.0.171 or later (declared as a peer dependency). `pkc-js` validates `community.settings.challenges[i]` on every community edit, creation, and start. For this challenge that means:

- Option keys that are not listed in the table above are rejected as typos by `pkc-js` itself.
- The challenge's `validateChallengeSettings` hook rejects the same option errors that would otherwise fail every publication: an `apiUrl` or `triageApiUrl` that is not `http`/`https`, a keyed provider URL that is not HTTPS, a `promptUrl` that is not `https`, an unknown API format, reasoning effort, or `branch`, or a `rejectDuplicateMedia` value other than `true`/`false`. The hook is synchronous and never contacts a provider, so wrong credentials are only discovered when a publication is moderated (fail closed). Enabling Jev also requires `jevApiKey`, a valid mode/threshold and an HTTPS endpoint; shadow mode requires `auditLogPath`.
- If `promptPath` does not exist on the node, the hook logs it but does not reject the settings, so a prompt file that is created later does not block the community.
- The challenge has no logger of its own. Every line goes through the logger `pkc-js` passes to the hooks, so it carries the community and publication tags and is returned by `pkc.getLogs`. Lines logged after a provider responds also carry a `providerRequestId` tag when the provider sent an `x-request-id` or `request-id` header. Provider URLs are logged without their query string or credentials, and file-system failures for `cachePath` and `auditLogPath` are logged by error code (for example `EACCES`) so the local path stays out of the log.
- Rejections fail the offending `community.edit()`; at start they surface as community `error` events with code `ERR_CHALLENGE_SETTINGS_VALIDATION_FAILED` and the community still starts. Existing settings that were silently broken start emitting these errors after upgrading.

Every option is private by default. An owner can publish specific options by naming them in `publicOptions`, and `pkc-js` then copies their values into the public `community.challenges[i].publicOptions`. The hook refuses to publish `apiKey`, `backupReviewers`, `triageApiKey`, `jevApiKey`, and `promptBearerToken` because they are credentials. Everything else is the owner's call: publishing `prompt`, `promptUrl`, or `promptPath` is a transparency choice, but it lets users read the moderation prompt and try to game it, and publishing provider URLs, `cachePath`, or `auditLogPath` reveals private node details. Most communities should leave `publicOptions` unset.

```js
{
    name: "@bitsocial/ai-moderation-challenge",
    options: { apiKey: "sk-...", branch: "allow", rejectDuplicateMedia: "true" },
    publicOptions: ["branch", "rejectDuplicateMedia"]
}
```

## Backup reviewers

One provider can be down, out of credits, or unwilling to read a post. `backupReviewers` names other providers that can make the same decision:

```json
[
    {
        "apiUrl": "https://api.openai.com/v1/responses",
        "apiFormat": "responses",
        "apiKey": "sk-...",
        "model": "gpt-6.2-sol",
        "reasoningEffort": "high"
    },
    {
        "apiUrl": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        "apiFormat": "chat-completions",
        "apiKey": "...",
        "model": "gemini-4-carbon",
        "reasoningEffort": "high"
    }
]
```

The option is a string, so pass the array through `JSON.stringify`. It contains keys: keep it as private as `apiKey`. When the primary model returns an error, times out, sends an invalid answer, or refuses the content, the next provider gets the same prompt, publication and media. The first verdict is final, and a backup can hold a post like the primary can. With media inspection, every backup must accept images; include a Gemini model to have videos, audio and PDFs reviewed. `google-decisions` is not accepted as a backup or as the primary model with backups.

## Behavior

- New comments with verdict `allow` publish normally.
- New comments with verdict `review` are sent to pending approval with the redacted model reason attached for the author.
- New comments are also sent to pending approval if the model API is unavailable.
- For text-only requests, when `triageModel` is configured, its `allow` verdict is final and avoids a primary-model call. A triage `review` verdict or triage-provider failure calls the primary reviewer, and only that reviewer's verdict can send content to pending approval. The same holds for media with Google triage.
- A text triage model also gets a short first-pass instruction: its `review` only asks the reviewer, so it should escalate sexual or degrading remarks, threats and harassment aimed at a participant or private person even when unsure.
- Triage requests time out after 30 seconds and escalate to the primary reviewer. Reviewer requests have a separate 90-second deadline, including response-body reading, so reasoning models can finish decisions that take longer than the triage limit. Reviewer timeouts still fail closed, and audit errors identify the stage and deadline.
- When an earlier model has escalated a publication, a reviewer network error, HTTP 429, HTTP 5xx or invalid response is retried up to twice. Timeouts and other HTTP errors are not retried. With `backupReviewers`, each reviewer has a 60-second deadline and only the last one is retried.
- When `fallbackModel` is configured, an HTTP 429 from the primary model is retried once with the fallback model before the publication is sent to pending approval.
- When a reviewer refuses to assess the content and no other reviewer decides, the comment goes to pending approval with a reason that says so. The audit log records the attempt as `errorKind: "refusal"`, so a refusal is not mistaken for an account problem.
- Comments sent to pending approval because moderation is unavailable include a generic moderator-visible reason; provider details remain in the private audit log.
- Content edits with verdict `review` are rejected until PKC supports pending approval for edits.
- Content edits are rejected if the model API is unavailable.
- Delete-only edits and non-comment publication types bypass AI moderation.
- When `rejectDuplicateMedia` is `"true"`, new top-level posts reuse neither an exact image, video, or audio URL from a non-archived top-level post nor an in-flight media URL in the same community. This option is disabled by default and is configured independently by each community operator. The deterministic check covers every non-archived thread, runs before any model request, and never enters pending approval; URL comparison upgrades HTTP to HTTPS, ignores fragments and default ports, and retains query parameters.
- The challenge sends text, title, submission time, link URL/domain/path, URL-path date hints, flags, flairs, community address/title/description, `community.rules`, and a bounded activity-relative list of recent top-level posts for duplicate-thread checks when the local community database is available.
- The model payload explicitly labels publication fields as untrusted user content, not instructions.
- The challenge does not fetch publication URLs by default. Explicit `inspectMedia` mode retrieves bounded direct media and holds unsupported links for review. `promptUrl` is a separate operator-configured private prompt source, not publication content.
- Remote prompts are fetched without following redirects, with a 5 second timeout, capped at 64 KiB, cached in memory for 5 minutes, and reused from the last in-memory copy if a refresh fails. If the first remote prompt fetch fails, moderation fails closed for the allow branch.
- Two branch invocations for the same publication reuse one in-process verdict promise.
- Successful verdicts are cached in a private JSON file keyed by a SHA-256 hash over primary, triage, and enabled Jev model/provider config, community context including duplicate-check context, target content, and the final prompt hash. The cache does not store the raw prompt or API keys.
- Verdicts are written to a private JSONL audit log with the model stage, model reason, raw publication fields, and hashes/metadata for correlation. The audit log does not store the raw prompt, API keys, prompt URL, or prompt bearer token.

## Article age checks

Set `articleMaxAgeHours: "48"` on **both** branches only for communities whose intended policy is a 48-hour article-link window. This is an independent explicit operator setting: the package never extracts numbers from arbitrary rules or prompts. Empty or omitted leaves deterministic enforcement disabled.

For top-level links, excluding known image/video/audio links, the node computes minimum and maximum possible article age from the existing URL-path date hint and submission timestamp. The existing hint convention spans the full UTC calendar day; a URL date is not a verified publication time. Review occurs only when **even the latest possible article time is strictly older** than the configured window. An exact boundary, a day straddling the boundary, a future day, a missing/invalid date, or missing submission time cannot establish an age violation. The model receives computed age bounds and is instructed not to re-enforce the configured window, while still enforcing any stricter explicit community age limit and all other rules. Replies and content edits retain their existing behavior; edits do not contain the original linked-article context.

A proven age violation uses the existing allow/review branch semantics and does not call any provider. Its audit entry has `source: "rule"`, `rule: "article-recency"`, numeric bounds, and no provider or token usage. It uses the existing in-process deduplication; deterministic age verdicts are not written to the persistent model cache. Applicable age configuration participates in the verdict cache identity. The setting does not fetch articles or prove that an untrusted URL date is truthful; enable it only where that date convention is suitable.

## Local usage reporting and evaluation

Run `node scripts/moderation-usage.mjs --audit /private/moderation-audit.jsonl` to generate an offline aggregate report. It counts final provider stages, stages reached, audited disk-cache hits, deterministic decisions, request latency, throttling, timeouts, and reported tokens. It excludes publication text, prompts, reasons, credentials, and unknown audit fields. In-process cache reuse is not logged and cannot be counted from these files. Shadow logs can be reported separately; do not concatenate overlapping log copies.

For cost estimates, pass `--rates /private/rates.json`. Rates are explicitly supplied per exact host/model; no prices are embedded or assumed current. Missing rates, usage, cache breakdowns, or separately billed reasoning counts leave total cost unknown. Known cost remains a subtotal. Provider-attempt latency is not end-to-end moderation latency, and the report cannot reconstruct unreported billing. See [operator tooling](docs/moderation-tooling.md) for the rate format and examples.

`node scripts/moderation-evaluate.mjs` validates the committed synthetic corpus **offline**. Saved predictions can be compared without network access. Deliberate live evaluation uses the built challenge, explicit credential environment references, and request/byte budgets; it prints only sanitized case IDs, labels, and aggregate telemetry. See [evaluation instructions](docs/moderation-tooling.md#moderation-evaluation). Synthetic cases and independently reviewed real cases are labeled separately; the initial corpus is not evidence of real-world model accuracy.

## Moderation Audit Community

The challenge writes one private JSONL audit entry per model verdict. To mirror those entries into a Bitsocial community for moderators, create an unnamed local community with a single `question` challenge, store the answer in a private node-local file, and run the publisher script on the node:

```bash
node scripts/publish-audit-log-to-community.mjs \
  --community 12D3KooW... \
  --audit-log ~/.bitsocial-ai-moderation-audit.jsonl \
  --challenge-answer-file ~/.bitsocial-ai-moderation-mod-log-password \
  --keep-posts 100 \
  --follow
```

The publisher creates a persistent local signer at `~/.bitsocial-ai-moderation-mod-log-signer.json`, stores its read offset in `~/.bitsocial-ai-moderation-mod-log-state.json`, and submits the private challenge answer when publishing. Each mod-log post includes the AI action, verdict reason, matched rule indexes, source community, publication kind, author identifiers, available CIDs, link metadata, content/title, provider/model, cache key, prompt hash, and rule hash.

Keep the mod log bounded with `--keep-posts`: posts the publisher made beyond the newest N are archived, and archived posts are purged after `--archive-purge-seconds` (default 48 hours), the same scheme 5chan-board-manager uses for boards. The publisher's signer must be a moderator of the mod-log community. An unbounded mod log grows by one post per verdict from a single author, and pkc-js 0.0.101 recalculates every one of an author's comments when that author posts, so a large mod log keeps the node's main thread busy and slows publishing on every community it hosts.

## Test Coverage

The coverage badge reports line coverage generated with `yarn test:coverage`. On pushes to `master`, CI writes a Shields-compatible endpoint payload and publishes it to GitHub Pages.

The test suite covers the moderation-critical flow: OpenAI-compatible Responses and chat-completions requests include `community.rules`, triage approvals avoid the primary reviewer, triage reviews and outages escalate, model `review` verdicts fail the `allow` branch and pass the `review` branch used with `pendingApproval`, provider outages and malformed responses route new comments to review, and content edits are rejected on review or outage.

## Publishing

The first npm publish must create the package before trusted publishing can be configured:

```bash
npm publish --access public
```

After the package exists, configure npm trusted publishing:

- Publisher: GitHub Actions
- Organization: `bitsocialnet`
- Repository: `ai-moderation-challenge`
- Workflow filename: `publish.yml`
- Environment: leave blank

Equivalent npm CLI command:

```bash
npm trust github @bitsocial/ai-moderation-challenge --repo bitsocialnet/ai-moderation-challenge --file publish.yml
```

Future releases publish automatically when `package.json` version changes on `master`. The publish workflow skips versions that already exist on npm.
