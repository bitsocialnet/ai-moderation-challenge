# SFW media router (Bitsocial main node)

Bitsocial's SFW boards run two AI moderation branches (`allow` and `review`) whose challenge `path` points at `router.mjs` in an install folder under `/root/.local/share/bitsocial/sfw-media-<hash>/`. The router sends posts with media to inspect to this repository's media build (`google.mjs`), where Google Decisions can post them and only the board's own reviewer can hold them, and all other posts to the published package's text moderation in `../challenges/@bitsocial/ai-moderation-challenge/`. Which posts count as media comes from `src/media-targets.ts`, bundled as `media-targets.mjs`.

Each deploy is a new folder named after a hash of all its files (`google.mjs`, `router.mjs`, `media-targets.mjs` and the deploy scripts), so any change gives a new `path` and the daemon imports fresh modules. Folders up to `sfw-media-f04dbd86` were named after the `google.mjs` hash alone.

## Deploy

When the release also changes text moderation, upgrade the package on the node first (`bitsocial challenge install @bitsocial/ai-moderation-challenge@<version>`): an install loads the package version present when the daemon first imports its router, and keeps it until the daemon restarts. New options must also exist in that version before a board can set them.

1. On a clean checkout: `corepack yarn build`, then `node deploy/sfw-media/build.mjs /tmp/sfw-media`.
2. Copy the printed folder to `/root/.local/share/bitsocial/` on the node. In it, copy `google.key` (mode 600) from the previous install and link `node_modules` to `../challenges/@bitsocial/ai-moderation-challenge/node_modules`.
3. From the new folder, with `<previous>` the install the boards use now:
    - `node probe.mjs sports-posting.bso <previous>` checks routing against a board's real settings and providers;
    - `python3 switch.py <previous> inventory`, then `canary sports-posting.bso`, `apply` and `verify`;
    - `node rpc-verify.mjs <previous>` checks every switched board through the daemon and fails if any is stopped.

`switch.py` keeps each rollout's manifest and the boards' prior challenges in `rollouts/<previous-install-name>/`. To roll back, run the same steps from the previous install with the new one as `<previous>`; that rollout gets its own state, so earlier manifests are never reused. Installs up to `sfw-media-f04dbd86` keep `manifest.json` and `backups/` at their root, so before rolling back to one of them, copy this version's `switch.py` and `rpc-verify.mjs` into it.
