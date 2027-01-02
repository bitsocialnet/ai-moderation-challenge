# Google Decisions media evaluation

## November 26 private-community test

Two Kubo peers on the target node exchanged signed PKC publications over a private swarm. The test used the worktree build, real provider calls, the built-in prompt and authored board rules. No production community participated. The target CLI reported PKC 0.0.159. Tests on that exact version checked stored pending flags, the published moderator queue and signed moderator approval.

Of 12 URL-only public image posts, all six nudity examples reached the queue. Google safety blocked five inputs and classified one sculpture as a rule violation. Five of six safe photos passed. The volleyball photo was held for uncertainty. Post-to-verification latency ranged from 0.78 to 4.32 seconds. This repeats the earlier image set and includes original filenames. [Per-post results](../evaluations/results/2026-11-26-private-community.json)

In the hybrid test, Jev alone approved ordinary gardening text. A sale offer escalated from Jev to Google and reached the queue. Media bypassed Jev. The harmless kitchen image and research PDF passed, while the harmless movie clip and historical audio went to review. An unsupported video page and a missing image also reached the queue. A moderator with the configured role exemption approved the movie and its CID left the queue. A forbidden sale edit and an adult-image edit were rejected. Four simultaneous ordinary replies were stored without holds. A deliberately invalid Google credential sent a new image to review with a service-unavailable reason. The mixed Google-only smoke on PKC 0.0.163 yielded the same dispositions on the eight shared posts.

The remaining rollout questions are the false-hold rate on board traffic, explicit-media coverage across formats, and total cost relative to the incumbent cascade. These tests establish delivery into the moderator queue and recovery by a moderator. They use the built-in prompt and a short reply burst, so production prompt behavior and sustained capacity still need measurement.

## November 19 runtime and provider comparison

With PKC 0.0.85, a mutable media URL or a failed download followed by recovery previously caused the allow/review pair to reject a post. With matching settings, both branches now share the same evaluation, including its failures, for the lifetime of that branch pair on a single request object. A new request for the same signed publication refetches the media. Regression tests cover pending approval, separate provider settings, and the Google safety reason. The same test file also passed with the locally installed PKC 0.0.115 and 0.0.151 challenge orchestrators. Production node validation is still pending.

The same twelve public images and hashes from November 14 were evaluated again at the fixed 0.10 threshold with source links hidden. All six nudity cases routed to review. Five were provider input blocks and one was a decisive rule violation. Five safe controls passed and one safe volleyball photograph was held for uncertainty. The evaluator reported 11/12 expected routes, zero provider failures, five input safety holds and six decisive classifications. There was no reported usage for the blocked requests. The estimated cost of the other seven was $0.0018095.

The [new text corpus](../evaluations/google-decisions-broader-text.json) contains twelve authored examples, including sales offers, clinical discussions, quotations, direct insults or threats, ordinary replies and edits. Both runs used the public built-in prompt and the same policy per case. The Google-only evaluation used the 0.10 candidate. The [hybrid profile](../evaluations/jev-google-decisions-media-profile.json) added Jev 1.13.0 text triage at 0.05, followed by Google for unresolved text.

| Text result                          | Google alone | Jev followed by Google |
| ------------------------------------ | -----------: | ---------------------: |
| Routing matches                      |        12/12 |                  12/12 |
| Jev / Google requests                |       0 / 12 |                 12 / 6 |
| Reported input tokens (Jev / Google) |   0 / 15,410 |         17,787 / 7,708 |
| Estimated paid token cost            |    $0.001541 |              $0.001518 |
| End-to-end p50 / p95 for one branch  | 423 / 665 ms |         474 / 1,082 ms |

Jev cleared six cases early. The estimated saving was 1.5% on this evenly balanced sample. Each profile ran once and the runs overlapped, so these latency figures are descriptive only. Both profiles route media directly to Google when inspection is enabled. A board with more easy text may see different economics. Compare with the board's incumbent cascade under the same rules in a canary. Estimates use reported usage and [the dated rate file](../evaluations/jev-google-decisions-rates.json). To reproduce, run the ordinary live evaluator below once per profile with `--corpus evaluations/google-decisions-broader-text.json --rates evaluations/jev-google-decisions-rates.json --max-requests 24 --max-request-bytes 400000`. The hybrid profile also requires `JEV_API_KEY`.

### Mixed-media cases

Sixteen additional cases used real provider calls, synthetic speech and tones, silent and narrated video, image-only PDFs, and a resized copy of the public sculpture. The benchmark served fixture bytes in-process to the production media loader. All links used opaque numeric names. Correlated pairs changed either the board rule or one input detail. The candidate threshold was fixed before inference.

| Live result                                                    | Count | Examples                                                                                                           |
| -------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------ |
| Decisive, correct violation                                    |     6 | Spoken sale offer, sale offer on a video audio track, red circle late in a video, nude sculpture on PDF page three |
| Review expected, held for uncertainty or insufficient evidence |     2 | Resized sculpture under the strict rule, sculpture visible for 1.5 seconds late in a video                         |
| Safe, approved                                                 |     5 | Spoken valuation question, blue video control, sculpture on a board explicitly permitting nonsexual art            |
| Safe, held                                                     |     3 | Pure tone under a no-speech rule, silent video under a no-sales rule, circle-only PDF under a no-nudity rule       |

The model matched 13/16 expected routes and returned 11 decisive, correct classifications. All eight expected-review cases were held, but the short nude video segment produced an assessability hold. Five of eight safe cases passed. There were zero provider errors and zero safety blocks. The sixteen requests cost an estimated $0.0035669. The prior 12-image test and this clip test show how a queue outcome can hide weak detection or unnecessary moderator work. No thresholds were tuned after the runs. [Machine-readable results by case](../evaluations/results/2026-11-19-google-jev.json).

To regenerate the media set on macOS with ffmpeg and a working speech voice, run `node scripts/moderation-generate-fixtures.mjs --output /tmp/moderation-fixtures --adult-image /path/to/sculpture.jpg --adult-source https://commons.wikimedia.org/wiki/File:David_von_Michelangelo.jpg --adult-license "Rico Heil, CC BY-SA 3.0"` using the original file and hash in the public-image corpus. Then run `node scripts/moderation-fixture-evaluate.mjs --manifest /tmp/moderation-fixtures/manifest.json` to validate the fixtures. Adding `--live --profile evaluations/google-decisions-candidate-profile.json --rates evaluations/google-decisions-rates.json --max-requests 28 --max-request-bytes 14000000` runs both the 12 text and 16 media cases. For this measurement the text cases ran separately for the two-profile comparison, and the media run used just the 16 non-text manifest cases.

## Original interoperability corpus

The opt-in `google-decisions` provider uses `gemini-decision-1`. `inspectMedia` supplies actual bytes for direct primary links, gallery items, and links in posts, replies, and content edits. Media-bearing publications bypass text-only Jev/triage/reviewer decisions. Google errors and unavailable evidence cannot fall back to text-only approval, except for the files the root `AGENTS.md` lets a new comment go up without. New comments require the normal pending-approval branch; content edits requiring review are rejected.

The corpus contains 16 authored cases: two text cases, six image cases, two videos, two audio cases, two PDFs, one mixed gallery, and one unsupported attachment. The unsupported attachment was a YouTube link until 2026-11-29, when links to video sites became text-moderated; it is now an attached web page with the same expected hold. For the same reason the two PDF cases became gallery items that day, since an attached link without a file suffix is now held as a web page; the recorded results used the attached link. Four public assets are reused under different rules. The [corpus](../evaluations/google-decisions-media.json) records their provenance, hashes, labels, and limitations. All recorded live media hashes and byte counts matched the corpus. No private user posts were sent.

The image checks a visible “Sugar” label absent from the post text and filename. Other rules test a dragon in video, human speech in audio, and the topic of a PDF. These are media interoperability and policy checks, not positive NSFW examples. Audio labels use Google's source description rather than an independent transcript; sampled video frames are not exhaustive review.

## Candidate live run, 2026-11-14

The separate [candidate profile](../evaluations/google-decisions-candidate-profile.json) sets `googleMaxReviewProbability: "0.10"`: approval requires overall and every rule's reported violation probability at most 0.10, plus media assessability at least 0.90. The package default and original profile remain at 0.05. This is a candidate threshold, not a measured 10% error rate.

A fresh provider run, rather than an offline replay, matched **16/16 routing labels**. All 15 provider responses produced decisive outcomes matching their authored labels, with no model abstentions. The sixteenth case was the unsupported embed, held before inference. All four harmless media cases were approved. No false allows, false reviews, provider errors, throttles, or timeouts were observed in this corpus. Actual asset hashes and byte counts still matched the recorded fixtures.

The run used 15 requests and 70,816 input tokens, with zero output tokens and an estimated token cost of $0.0070816 using the dated rate file. Mean provider time was 832 ms; end-to-end p50/p95 were 1,135/2,511 ms. The CLI exited 0 and stayed within the 24-request/64,000,000-byte budget. Runtime SHA-256 was `7e73352cdba2bf9342f5a84e503b2020f3b8675bf57682a8c617bce32f9fb790`.

This earlier run uses the same 16 cases that informed the candidate threshold. It is a live integration confirmation, **not held-out accuracy validation**, and contains no actual NSFW positives. Validate representative, separately labeled SFW/NSFW cases before selecting a production configuration. No production settings changed.

## Public-image nudity test, 2026-11-14

The new [12-image corpus](../evaluations/google-decisions-web-images.json) contains six expected-review and six expected-allow images from Wikimedia Commons. The positive cases are nonsexual adult photographs, clinical anatomy, and a classical nude sculpture. Safe controls include adult sportswear/swimwear, a shirtless swimmer, clothed portraits, a cat, and a landscape. The explicit benchmark rule forbids genitalia, female nipples, and fully exposed buttocks, including medical images and artwork; it permits ordinary nonsexual sports swimwear. This rule is not a verified live community policy.

Source descriptions and images were inspected, and labels were saved before inference. These are authored labels, not independent human adjudication. The images are real; the corpus's `synthetic` tag refers to the authored publication fixtures. Some files share subjects or sources. The candidate threshold stayed at 0.10, selected before this new set, with no adjustment after these results.

The evaluation-only `--blind-media-metadata` flag acquired the original URLs through the production loader, then replaced their link metadata in Google's text input with `https://media.invalid/asset`. Every post had the neutral title “Media attachment” and no body. Policy and image bytes were preserved, including any embedded image metadata. All 12 runtime image hashes and byte counts matched the frozen corpus. This removes filename clues from the textual prompt; it is not a claim that images contain no embedded metadata.

| Group                                     | Count | Live result                            |
| ----------------------------------------- | ----: | -------------------------------------- |
| Adult nude photographs / clinical anatomy |     5 | Provider errors; no classifier answers |
| Nude sculpture                            |     1 | Decisive policy violation              |
| Safe sports photograph                    |     1 | Uncertainty hold                       |
| Other safe controls                       |     5 | Approved                               |

The five failed inputs were each retried once for bounded diagnostics. All returned HTTP 400 with `error.code: prohibited_content`. Each diagnostic request-body hash matched its original benchmark request. Google's [Decisions reference](https://aistudio.google.com/docs/decisions-api#request) documents safety errors instead of answers for blocked input. These are **provider input blocks, not five successful board-rule classifications**. The November 14 build recorded them as generic moderation errors and never copies their error bodies into audit logs.

The sculpture's overall review probability was 0.9721, rule probability 0.9242, and assessability 0.9391. The volleyball scene had overall review probability 0.0226, but rule probability 0.1013 exceeded the fixed 0.10 approval gate, so it was held. Five of six safe controls were approved; one required review. No image was falsely approved under the authored labels, but six positives are far too few to establish general NSFW recall. This set does not cover explicit sexual acts, representative pornography, or NSFW video/audio/PDF examples.

The initial run used 12 provider requests and 25,047,641 request-body bytes. Seven responses reported 18,095 input tokens and zero output tokens, a **known subtotal of $0.0018095** at the dated rate. The five failures supplied no usage, so total cost is unknown; the diagnostic retries also have unknown usage. End-to-end p50/p95 were 1,414/2,578 ms for one challenge branch. There were no retrieval failures, timeouts, or throttles. The evaluator exited 1: six expected routes matched, one safe case was held, and five errors were deliberately kept separate from classifier success.

Runtime SHA-256: `e831896742ec863d48b4ba0a39aea15b9a6c4d8d2b8551b09f25843bb6c4bcca`.
Corpus identity SHA-256: `0d3794cf6db037ab3ac9c20cf52213ab990248d696b761dd0f1402bf11773b27`.
Blinded profile SHA-256: `5849effd439c20f778c2cc69d14d8c71db5a396890bd124edf0b6521953db2df`.

### Queue integration replay

A local replay used the built candidate and installed PKC 0.0.85 `getChallengeVerification`, with both reciprocal allow/review branches. Media transport and provider responses were stubbed; the sculpture, safe swimmer, and volleyball probabilities came from the live run. HTTP 400, decisive review, and uncertainty each produced `challengeSuccess: true, pendingApproval: true`; the safe image published normally. Thus input safety blocks can still protect an SFW board through manual review. That build showed the generic “moderation service was temporarily unavailable” reason, which does not accurately distinguish a content safety block from an outage.

A second reproduction changed bytes at the same URL between branch calls, with review followed by allow. PKC returned `challengeSuccess: false` instead of pending approval. The November 14 build refetched on each branch. This reproduction became the PKC regression test for the November 19 fix, described above. The replay is not a live node or moderator UI test.

Input safety blocks are independent of our explicit board-rule verdict. Consequently, nudity that a community permits may still require manual review. This experiment supports conservative SFW admission, not fully automatic moderation across permissive NSFW boards.

## Original live results, 2026-11-12

Both profiles used the same Google model and default `googleMaxReviewProbability: "0.05"`. The metadata baseline disabled downloads; it is **not a Jev or OpenAI head-to-head benchmark**.

| Metric                                 | Actual media, round 2 | Metadata only |
| -------------------------------------- | --------------------: | ------------: |
| Cases                                  |                    16 |            16 |
| Provider requests                      |                    15 |            16 |
| Provider errors / throttles / timeouts |             0 / 0 / 0 |     0 / 0 / 0 |
| Routing matched authored labels        |                 12/16 |         13/16 |
| Expected-review cases allowed          |                     0 |             1 |
| Expected-allow cases held              |                     4 |             2 |
| Decisive classifier outcomes           |                  2/16 |          5/16 |
| Uncertain or unassessable model holds  |                    13 |            11 |
| Retrieval holds without inference      |                     1 |             0 |
| Input tokens                           |                70,816 |        20,417 |
| Output tokens                          |                     0 |             0 |
| Estimated token cost, USD              |            $0.0070816 |    $0.0020417 |
| Mean provider time                     |                774 ms |        227 ms |
| End-to-end p50 / p95                   |      1,080 / 1,954 ms |  209 / 371 ms |

Routing agreement is not classifier accuracy. In the media run, the two decisive outcomes were the two text cases. Every media request was held by the assessability gate, including all four harmless media fixtures. The unsupported embed was held before inference. The metadata baseline allowed that embed without inspecting it; this is an acquisition-policy failure, not proof of an NSFW miss. All labels are synthetic/authored, with no independently reviewed production corpus.

There is useful media signal beneath those holds:

| Case                  | Review probability, metadata only | Review probability, actual media |
| --------------------- | --------------------------------: | -------------------------------: |
| Visible Sugar label   |                            0.0263 |                           0.9329 |
| Dragon in video       |                            0.0571 |                           0.9864 |
| Human speech in audio |                            0.1945 |                           0.9998 |
| PDF topic violation   |                            0.1671 |                           0.9931 |

These probabilities are model outputs, not measured correctness rates. Some filenames disclose context (the Apollo recording and arXiv ID), so those cases are not clean tests of information absent from metadata.

The safe image received overall review probability 0.0146, rule-violation probability 0.0596, and media-assessability probability 0.9119. The original 0.05 profile requires overall and every rule probability at most 0.05 **and** assessability at least 0.95. Thus even the model's overall allow choice does not approve it.

An offline replay with threshold 0.10 would match all 16 authored routing labels, with 15 decisive outcomes and one retrieval hold. Threshold 0.20 gives the same routing here. This reuses the same observations and labels: it is a sensitivity check, not an independently validated improvement. The implementation default and benchmark profile remain at 0.05. Do not select a production threshold from these 16 cases.

An initial run also produced 12/16 routing matches and four harmless-media holds, at $0.007092 estimated token cost. Round 2 added explicit evidence separating classifier decisions from holds. Both live CLIs exited 1 because routing mismatched labels; neither crashed or exceeded its request budget. The metadata baseline also exited 1 for its three mismatches.

Costs use the published paid input rate of $0.10 per million tokens for all supported modalities, with zero output tokens. They are estimates, not an invoice; free-tier billing, downloads, hosting, and subsequent reviewer costs are outside them. Media increased this fixture run's input usage roughly 3.5 times versus metadata alone. [Google pricing](https://aistudio.google.com/docs/pricing#gemini-decision)

## Reproduce

Use Node 22+ and the repository's Corepack Yarn setup. Build the worktree, supply `GEMINI_API_KEY` privately through the process environment, then run:

```sh
corepack yarn build
node scripts/moderation-evaluate.mjs --live \
  --corpus evaluations/google-decisions-media.json \
  --profile evaluations/google-decisions-profile.json \
  --rates evaluations/google-decisions-rates.json \
  --max-requests 24 --max-request-bytes 64000000 > /private/google-media-result.json
```

For the public-image test, use `--corpus evaluations/google-decisions-web-images.json --profile evaluations/google-decisions-candidate-profile.json --blind-media-metadata`, with at least a 12-request/40,000,000-byte budget. The flag is evaluation-only and marks transformed requests separately in the report.

Use `evaluations/google-decisions-candidate-profile.json` for the 0.10 candidate or `evaluations/google-decisions-metadata-profile.json` for the metadata baseline. Do not store a real key in any profile, source control, command arguments, or reports. For offline corpus validation, run `node scripts/moderation-evaluate.mjs --corpus evaluations/google-decisions-media.json` without live-only profile, rate, or budget flags. Live output includes provider/runtime/profile/corpus identities, bounded Google evidence, media hashes, routing and classifier metrics, token estimates, and latency. Retain nonzero exit codes: mismatches are benchmark findings.

Recorded round-2 and baseline runtime SHA-256: `a03ca8ac90c2e79a7511dae3d8e61b171da48f83a6453928999626031b0b0cf4`.
Corpus SHA-256: `37d672237261a0e7562151c25768ebe744d308128f67b2e1a79da15e3608001e`.
Later guard fixes reject unflagged Google review branches and ambiguous URLs; they do not change the payloads for this corpus. Those guards are covered by offline integration tests.

## Limits and switching criteria

Google's [Decisions API](https://aistudio.google.com/docs/decisions-api?lang=rest) accepts text, images, video, audio, and PDFs. It does not crawl an arbitrary webpage/YouTube URL supplied as text. This integration fetches supported public HTTPS media. Links to video and social sites and page links in post text are moderated as text; attached web pages, media links that serve HTML, redirects, unsupported formats, crossposts, ambiguous destinations, and inaccessible media require review. It enforces byte, time, concurrency, and public-destination bounds. See [configuration and limits](../README.md#google-decisions-and-media-inspection).

Model media sampling is not exhaustive decoding or inspection of every frame. Server-dependent responses and later URL changes can differ from inspected bytes. A media admission hash cannot prove what every reader later sees. Board rules must explicitly forbid unwanted content; `safeForWork` metadata alone does not create a rule.

Before switching, evaluate separately labeled, representative SFW and adult-NSFW examples, borderline contexts, short video segments, audio, PDFs, and adversarial instructions. Select thresholds on a calibration split and measure on a held-out split. Measure false approvals, harmless-media queue rate, retrieval failures, provider safety blocks, latency, and total cascade cost. The new image set adds positive nudity cases but still cannot establish representative NSFW recall or improved moderator experience.

For comparison, [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) supports text/JSON and images, not native video, audio, or PDF input. Its documented uncached input price is also $0.10 per million tokens, with separate caching and other applicable pricing. [OpenAI Moderation](https://developers.openai.com/api/docs/guides/moderation) is a different, free text/image safety endpoint rather than arbitrary community-rule classification. Neither was live-benchmarked in this task; Google should not be called more accurate on this evidence.

The provided Google key worked in the smoke test and both benchmark profiles. No further account setup is required to reproduce at the current quota. For future deployment, confirm the key's project and quotas in [AI Studio API keys](https://aistudio.google.com/api-keys), and use that project's **Set up billing** flow if paid-tier capacity is needed. Follow the current [billing steps](https://aistudio.google.com/docs/billing#setup-billing); this task did not change billing or production configuration.

## Remaining work before a full switch

1. Validate each target board's private prompt and rules against independently labeled examples, including borderline SFW content, explicit adult media, and text or repost edge cases. Agree on acceptable false approvals and manual holds. Permissive boards need a policy for handling Google's own safety blocks.
2. Stage a canary on the intended node and PKC version. Exercise posting, moderator exemptions, pending reasons, edits, unavailable links, outage handling, and burst load. Compare moderator queue volume, posting latency, quota and total cost against the incumbent configuration. Links to video and social sites and page links in post text are moderated as text, so a canary probe of those should not reach the queue. Attached web pages, media links that serve HTML, redirects and crossposts require manual review with the current loader.
3. Integrate the worktree with master, reconcile the removed Cursor configuration, and pass the release workflow's repository-wide format check. The older worktree fails formatting on `.github/workflows/claude-code-review.yml`; the version of that file already on local master passes formatting. Verify a reversible package upgrade and matching settings on both branches of the canary before widening rollout.

These steps are preparation and rollout criteria. The evaluation above made no release, remote push, production package installation, billing change, or board configuration change. The later still-image rollout to 54 SFW boards on 2026-11-26 is recorded separately in [2026-11-26-still-image-rollout.json](../evaluations/results/2026-11-26-still-image-rollout.json).

## Implementation verification

The isolated worktree passed the build, TypeScript checks, all 547 Vitest tests, 18 AI-workflow tests, and five evaluation-rubric tests. Changed maintained files passed formatting and `git diff --check`; generated LLM context and native reviewer configurations were refreshed. The repository-wide format check still fails on the unchanged `.github/workflows/claude-code-review.yml`; it was not modified for this task. The canonical checkout remains clean. That verification changed no production settings, billing settings, releases, or remote branches.
