// Builds an install folder for router.mjs. Run `corepack yarn build` first, then:
//   node deploy/sfw-media/build.mjs <parent-dir>
// It writes <parent-dir>/sfw-media-<first 8 hex of sha256(google.mjs)>/ and prints that path.
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const parent = process.argv[2];
if (!parent) throw new Error("usage: node deploy/sfw-media/build.mjs <parent-dir>");
const here = new URL(".", import.meta.url);
const root = new URL("../../", import.meta.url);

const google = await readFile(new URL("dist/index.js", root));
const install = join(parent, `sfw-media-${createHash("sha256").update(google).digest("hex").slice(0, 8)}`);
await mkdir(install, { recursive: true });
await writeFile(join(install, "google.mjs"), google);
await esbuild.build({
    entryPoints: [new URL("src/media-targets.ts", root).pathname],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile: join(install, "media-targets.mjs")
});
for (const file of ["router.mjs", "switch.py", "probe.mjs", "rpc-verify.mjs"]) {
    await copyFile(new URL(file, here), join(install, file));
}
console.log(install);
