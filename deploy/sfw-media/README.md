# SFW media router (Bitsocial main node)

Bitsocial's SFW boards run two AI moderation branches (`allow` and `review`) whose challenge `path` points at `router.mjs` in an install folder under `/root/.local/share/bitsocial/sfw-media-<hash>/`. The router sends posts with media to inspect to the Google Decisions build of this repository (`google.mjs`) and all other posts to the published package's text moderation in `../challenges/@bitsocial/ai-moderation-challenge/`. Which posts count as media comes from `src/media-targets.ts`, bundled as `media-targets.mjs`.

Each deploy is a new folder named after its `google.mjs` hash, so the daemon imports fresh modules when a board's `path` changes.

## Deploy

1. On a clean checkout: `corepack yarn build`, then `node deploy/sfw-media/build.mjs /tmp/sfw-media`.
2. Copy the printed folder to `/root/.local/share/bitsocial/` on the node. In it, copy `google.key` (mode 600) from the previous install and link `node_modules` to `../challenges/@bitsocial/ai-moderation-challenge/node_modules`.
3. From the new folder, with `<previous>` the install the boards use now:
    - `node probe.mjs sports-posting.bso <previous>` checks routing against a board's real settings and providers;
    - `python3 switch.py <previous> inventory`, then `canary sports-posting.bso`, `apply` and `verify`;
    - `node rpc-verify.mjs` checks every switched board through the daemon.

`switch.py` keeps each board's prior challenges in `backups/`. To roll back, run it from the previous install with the new one as `<previous>`.
