# src/AGENTS.md

These rules apply to `src/**`. Follow the repo-root `AGENTS.md` first, then use this file for runtime challenge code.

- Keep challenge metadata, PKC integration, provider calls, and cache behavior in `src/index.ts` unless a split clearly reduces complexity.
- Keep option, API format, branch, and model-verdict validation in `src/schema.ts`.
- Treat external input as untrusted: challenge settings, community runtime data, provider responses, file-backed prompts, and file-backed caches all need parsing or guards.
- Preserve privacy boundaries. Do not persist raw prompts, API keys, authorization headers, or publication content in cache files or logs.
- Preserve fail-closed behavior for unavailable or malformed model responses.
- Do not fetch publication URLs by default. Only explicit `inspectMedia` mode may load bounded direct media through the validated media loader; never let text-only approval bypass unavailable or unassessed media, apart from the two cases the root `AGENTS.md` allows for new comments: a file that could not be downloaded, and a file type no reviewer opened that Google could not assess but found no likely violation in.
- When changing request payloads, response parsing, cache keys, or option defaults, update `tests/challenge.test.ts` or a nearby test file.
- Select affected checks with the root `docs/agent-playbooks/verification.md`; runtime integration and release changes require build/type-check/full tests.
