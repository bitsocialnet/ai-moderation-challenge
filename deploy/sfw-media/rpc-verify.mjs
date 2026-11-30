// Checks through the node's RPC that every switched board runs both branches from this install and is started.
// Run from this install folder after `switch.py <previous-install-dir> apply`: node rpc-verify.mjs <previous-install-dir>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const previous = process.argv[2];
if (!previous) throw new Error("usage: node rpc-verify.mjs <previous-install-dir>");
// A filesystem path, so characters such as # in an install name stay part of it.
const manifest = join(dirname(fileURLToPath(import.meta.url)), "rollouts", basename(resolve(previous)), "manifest.json");

// pkc-js comes from the installed bitsocial CLI, so this talks to the daemon with its own client version.
let cli = dirname(realpathSync(execFileSync("which", ["bitsocial"], { encoding: "utf8" }).trim()));
while (
    !existsSync(join(cli, "package.json")) ||
    JSON.parse(readFileSync(join(cli, "package.json"), "utf8")).name !== "@bitsocial/bitsocial-cli"
) {
    if (dirname(cli) === cli) throw new Error("bitsocial CLI package not found");
    cli = dirname(cli);
}
const require = createRequire(join(cli, "package.json"));
const { default: PKC } = await import(require.resolve("@pkcprotocol/pkc-js"));
const entry = new URL("./router.mjs", import.meta.url).pathname;
const pkc = await PKC({ pkcRpcClientsOptions: ["ws://localhost:9138/"] });
const stopped = [];
let served = 0;
try {
    for (const [address, record] of Object.entries(JSON.parse(readFileSync(manifest, "utf8")))) {
        if (!record.target) continue;
        const community = await pkc.getCommunity({ address });
        const branches = community.settings.challenges.filter((challenge) => challenge.path === entry);
        if (branches.length !== 2 || !community.features?.safeForWork || !community.updatedAt) {
            throw new Error("Invalid deployed state for " + address);
        }
        served++;
        if (!community.started) stopped.push(address);
    }
    console.log(JSON.stringify({ served, started: served - stopped.length, stopped }));
    if (stopped.length) throw new Error(`${stopped.length} switched boards are not started`);
} finally {
    await pkc.destroy();
}
