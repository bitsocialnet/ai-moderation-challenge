// Builds an install folder for router.mjs. Run `corepack yarn build` first, then:
//   node deploy/sfw-media/build.mjs <parent-dir>
// It writes <parent-dir>/sfw-media-<first 8 hex of a sha256 over every file in the folder>/ and prints that path.
// Any change to google.mjs, the router, the bundled media rules or a deploy script gives a new folder, so a board's
// challenge path changes and the daemon imports fresh modules. Identical files give the same name.
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const parent = process.argv[2];
if (!parent) throw new Error("usage: node deploy/sfw-media/build.mjs <parent-dir>");
const here = new URL(".", import.meta.url);
const root = new URL("../../", import.meta.url);
const scripts = ["router.mjs", "switch.py", "probe.mjs", "rpc-verify.mjs"];

await mkdir(parent, { recursive: true });
const staging = await mkdtemp(join(parent, ".sfw-media-"));
try {
    await copyFile(new URL("dist/index.js", root), join(staging, "google.mjs"));
    await esbuild.build({
        entryPoints: [new URL("src/media-targets.ts", root).pathname],
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22",
        outfile: join(staging, "media-targets.mjs")
    });
    for (const file of scripts) await copyFile(new URL(file, here), join(staging, file));

    const hash = createHash("sha256");
    for (const file of ["google.mjs", "media-targets.mjs", ...scripts]) {
        const bytes = await readFile(join(staging, file));
        hash.update(`${file}\0${bytes.length}\0`).update(bytes);
    }
    const install = join(parent, `sfw-media-${hash.digest("hex").slice(0, 8)}`);
    if (!existsSync(install)) await rename(staging, install);
    console.log(install);
} finally {
    await rm(staging, { recursive: true, force: true });
}
