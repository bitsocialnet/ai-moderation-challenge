// Runs this install's router against one board's real settings with synthetic posts, before or after switching.
// Nothing is published; cache and audit go to a temporary folder. Calls the board's real providers.
//   node probe.mjs <board-address> <previous-install-dir>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";

// The challenge logs only through the logger its host passes in. The probe has no pkc instance, so errors go to
// stderr and trace lines are dropped.
const probeLog = Object.assign(() => {}, {
    error: (...args) => console.error(format(...args)),
    trace: () => {},
    child: () => probeLog
});

const [address, previous] = process.argv.slice(2);
if (!address || !previous) throw new Error("usage: node probe.mjs <board-address> <previous-install-dir>");
const entry = new URL("./router.mjs", import.meta.url).pathname;
const accepted = new Set([entry, resolve(previous, "router.mjs")]);
const community = JSON.parse(execFileSync("bitsocial", ["community", "get", address], { maxBuffer: 32e6 }));
const branches = community.settings.challenges.filter((challenge) => accepted.has(challenge.path));
if (branches.length !== 2 || !community.started) throw new Error("unexpected board state");
const factory = (await import(pathToFileURL(entry))).default;

const image = "https://upload.wikimedia.org/wikipedia/commons/e/e9/USA_Italy_London_2012.jpg";
const bitchute = "https://www.bitchute.com/video/pZTx0THcjsRT";
const cases = {
    "image + BitChute in text": { publication: { link: image, content: `it's over.\n${bitchute}` }, route: "google", files: 1 },
    "BitChute in text only": { publication: { content: `it's over.\n${bitchute}` }, route: "text" },
    "attached YouTube link": { publication: { link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", content: "Classic." }, route: "text" },
    "article link in text": { publication: { content: "Source: https://www.bbc.com/news/technology" }, route: "text" },
    // A deterministic hold: the allow branch must fail and the review branch must queue the post.
    "attached web page": {
        publication: { link: "https://www.bbc.com/news/technology" },
        route: "hold",
        reason: "www.bbc.com",
        branches: { allow: false, review: true }
    }
};

const work = mkdtempSync("/dev/shm/sfw-media-probe-");
let failed = false;
try {
    for (const [label, expected] of Object.entries(cases)) {
        const message = {
            challengeRequestId: new Uint8Array(16).fill(Object.keys(cases).indexOf(label) + 1),
            comment: { ...expected.publication, timestamp: Math.floor(Date.now() / 1000), author: { address: "private-routing-probe" } }
        };
        const audit = `${work}/${Object.keys(cases).indexOf(label)}.audit`;
        const outcomes = {};
        for (const challenge of branches) {
            const settings = {
                ...challenge,
                path: entry,
                options: { ...challenge.options, cachePath: audit + ".cache", auditLogPath: audit }
            };
            const branch = factory({ challengeSettings: settings });
            branch.validateChallengeSettings?.({ challengeSettings: settings, log: probeLog });
            const verdict = await branch.getChallenge({
                log: probeLog,
                challengeSettings: settings,
                challengeRequestMessage: message,
                community: {
                    address: community.address,
                    title: community.title,
                    rules: community.rules,
                    description: community.description,
                    features: community.features
                }
            });
            outcomes[settings.options.branch] = { success: verdict.success, reason: verdict.commentUpdate?.reason ?? verdict.error };
        }
        const entries = readFileSync(audit, "utf8").trim().split("\n").map(JSON.parse);
        const attempts = entries.flatMap((e) => e.attempts ?? []);
        const google = attempts.some((a) => a.apiFormat === "google-decisions");
        const hold = entries.some((e) => e.rule === "media-inspection-unavailable");
        const files = Math.max(0, ...entries.map((e) => e.media?.length ?? 0));
        const route = hold ? "hold" : google ? "google" : "text";
        const ok =
            route === expected.route &&
            (expected.files === undefined || files === expected.files) &&
            (expected.reason === undefined || outcomes.review?.reason?.includes(expected.reason)) &&
            Object.entries(expected.branches ?? {}).every(([branch, success]) => outcomes[branch]?.success === success);
        failed ||= !ok;
        console.log(JSON.stringify({ label, ok, route, files, outcomes, stages: attempts.map((a) => a.stage + ":" + (a.status ?? "")) }));
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
