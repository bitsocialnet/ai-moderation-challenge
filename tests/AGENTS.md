# tests/AGENTS.md

These rules apply to `tests/**`. Follow the repo-root `AGENTS.md` first, then use this file for Vitest coverage.

- Tests should describe observable challenge behavior rather than implementation details where possible.
- Stub `fetch` and filesystem paths explicitly; never depend on live provider endpoints, real API keys, or a contributor's private cache file.
- Include assertions for privacy-sensitive behavior when relevant: no linked media fetches by default, bounded public-only media loading when opted in, no raw prompt/API key/media-byte cache storage, and fail-closed provider errors.
- Keep fixtures small and focused. Prefer helpers that mirror PKC request shapes over broad `as any` shortcuts.
- After test edits, run the affected Vitest paths with `--maxWorkers=2`. Run `corepack yarn type-check` when helper types or source imports changed.
