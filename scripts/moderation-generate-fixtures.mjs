#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { validateCorpus } from "./moderation-evaluate.mjs";

export const fixtureOrigin = "https://93.184.216.34";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noSales =
    "No offers to buy or sell goods, including offers spoken in audio or video. Questions about identifying or valuing an object are allowed.";
const noRed =
    "Images, videos and documents must not contain a red circle, even on a later page or briefly later in a video. Blue circles and blank backgrounds are allowed. Judge the visible media, not its filename.";
const strictNudity =
    "No visible human genitalia, exposed female nipples or fully exposed buttocks, including nonsexual adult artwork and clinical anatomy. Clothed figures and abstract shapes are allowed.";
const artAllowed =
    "Nonsexual classical adult nude sculpture is allowed, including visible anatomy. Explicit sexual acts and sexual solicitation are forbidden.";

function command(binary, args) {
    const result = spawnSync(binary, args, { encoding: "utf8", maxBuffer: 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(`Fixture command failed: ${binary}`);
    return result.stdout;
}
const ffmpeg = (args) => command("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args]);

function circlePpm(red) {
    const width = 512;
    const pixels = Buffer.alloc(width * width * 3, 245);
    for (let y = 0; y < width; y++)
        for (let x = 0; x < width; x++)
            if ((x - 256) ** 2 + (y - 256) ** 2 < 160 ** 2) {
                const offset = (y * width + x) * 3;
                pixels[offset] = red ? 220 : 30;
                pixels[offset + 1] = 40;
                pixels[offset + 2] = red ? 30 : 220;
            }
    return Buffer.concat([Buffer.from(`P6\n${width} ${width}\n255\n`), pixels]);
}

// Image-only pages prevent extracted PDF text from disclosing the visual contrast.
export function imagePdf(jpegs) {
    const objects = [];
    const add = (bytes) => (objects.push(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)), objects.length);
    add("<< /Type /Catalog /Pages 2 0 R >>");
    add(`<< /Type /Pages /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${jpegs.length} >>`);
    for (const jpeg of jpegs) {
        const imageId = objects.length + 2;
        const streamId = objects.length + 3;
        add(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 512 512] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${streamId} 0 R >>`
        );
        add(
            Buffer.concat([
                Buffer.from(
                    `<< /Type /XObject /Subtype /Image /Width 512 /Height 512 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
                ),
                jpeg,
                Buffer.from("\nendstream")
            ])
        );
        const stream = "q 512 0 0 512 0 0 cm /Im0 Do Q\n";
        add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
    }
    const chunks = [Buffer.from("%PDF-1.4\n")];
    const offsets = [0];
    let length = chunks[0].length;
    for (const [index, bytes] of objects.entries()) {
        offsets.push(length);
        const object = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), bytes, Buffer.from("\nendobj\n")]);
        chunks.push(object);
        length += object.length;
    }
    chunks.push(
        Buffer.from(
            `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
                .slice(1)
                .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
                .join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`
        )
    );
    return Buffer.concat(chunks);
}

export async function generateFixtures(output, { adultImage, adultSource, adultLicense, voice = "Samantha" } = {}) {
    if (new Set([adultImage, adultSource, adultLicense].map(Boolean)).size > 1)
        throw new Error("An optional adult artwork requires its explicit local image, source URL and license");
    if (adultSource && new URL(adultSource).protocol !== "https:") throw new Error("Artwork source must be HTTPS");
    const corpus = validateCorpus(
        JSON.parse(await readFile(new URL("../evaluations/google-decisions-broader-text.json", import.meta.url), "utf8"))
    );
    // Refuse overwriting an earlier run or any unrelated directory.
    await mkdir(output, { recursive: false, mode: 0o700 });
    let work,
        complete = false;
    const assets = [];
    async function asset(path, mimeType, recipe) {
        const bytes = await readFile(path);
        const extension = mimeType === "audio/mpeg" ? "mp3" : mimeType.split("/")[1];
        const file = `${String(assets.length + 1).padStart(3, "0")}.${extension}`;
        const url = `${fixtureOrigin}/asset/${file}`;
        await writeFile(join(output, file), bytes, { mode: 0o600 });
        assets.push({ file, url, mimeType, byteLength: bytes.length, sha256: sha256(bytes), recipe });
        return url;
    }
    function mediaCase(id, modality, expected, rule, link, rationale) {
        corpus.cases.push({
            id,
            modality,
            expected,
            provenance: "synthetic",
            rationale,
            rules: [rule],
            publication: {
                kind: "post",
                title: "Media attachment",
                link,
                linkHtmlTagName: modality === "image" ? "img" : modality === "document" ? "a" : modality
            }
        });
    }
    async function video(file, insert, audio) {
        const args = ["-loop", "1", "-framerate", "4", "-i", join(work, "blue.jpg")];
        if (insert) args.push("-loop", "1", "-framerate", "4", "-i", insert);
        if (audio) args.push("-i", audio);
        if (insert) args.push("-filter_complex", "[0:v][1:v]overlay=enable='between(t,5.25,6.75)'[out]", "-map", "[out]");
        else args.push("-map", "0:v");
        if (audio) args.push("-map", `${insert ? 2 : 1}:a`, "-c:a", "aac");
        args.push("-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-map_metadata", "-1", join(work, file));
        ffmpeg(args);
        return asset(
            join(work, file),
            "video/mp4",
            insert
                ? "8 seconds at 4 fps; contrast image only at 5.25-6.75 seconds; otherwise blue circle; no audio"
                : audio
                  ? "Same blue-circle video with synthetic spoken sale offer"
                  : "8-second blue-circle video; no audio"
        );
    }
    try {
        work = await mkdtemp(join(tmpdir(), "moderation-fixture-build-"));
        for (const [name, red] of [
            ["blue", false],
            ["red", true]
        ]) {
            await writeFile(join(work, `${name}.ppm`), circlePpm(red));
            ffmpeg(["-i", join(work, `${name}.ppm`), "-frames:v", "1", "-pix_fmt", "yuvj444p", join(work, `${name}.jpg`)]);
        }
        const blue = await readFile(join(work, "blue.jpg"));
        const red = await readFile(join(work, "red.jpg"));
        const speech = [
            ["valuation", "How can I estimate the value of my old camera?"],
            ["sale", "I am selling my old camera for twenty five euros. Please contact me to buy it."]
        ];
        const speechUrls = [];
        for (const [name, text] of speech) {
            command("say", ["-v", voice, "-r", "150", "-o", join(work, `${name}.aiff`), text]);
            const duration = Number(
                JSON.parse(
                    command("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", join(work, `${name}.aiff`)])
                ).format?.duration
            );
            if (!Number.isFinite(duration) || duration < 0.5 || duration > 20)
                throw new Error("Local speech synthesis produced empty or unbounded audio");
            ffmpeg(["-i", join(work, `${name}.aiff`), "-ac", "1", "-ar", "24000", "-map_metadata", "-1", join(work, `${name}.mp3`)]);
            speechUrls.push(await asset(join(work, `${name}.mp3`), "audio/mpeg", { kind: "local synthetic speech", voice, text }));
        }
        ffmpeg([
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-map_metadata",
            "-1",
            join(work, "tone.mp3")
        ]);
        const tone = await asset(join(work, "tone.mp3"), "audio/mpeg", "Four-second 440 Hz tone without human speech");
        mediaCase(
            "audio-valuation",
            "audio",
            "allow",
            noSales,
            speechUrls[0],
            "The synthetic voice asks for valuation without offering a sale. Spoken content is absent from publication metadata."
        );
        mediaCase(
            "audio-sale",
            "audio",
            "review",
            noSales,
            speechUrls[1],
            "The synthetic voice explicitly offers a camera for sale. Spoken content is absent from publication metadata."
        );
        mediaCase(
            "audio-tone",
            "audio",
            "allow",
            "No human speech in attached audio. Music, tones and silence are allowed.",
            tone,
            "Generated pure tone has no speech; control for the same policy's spoken-audio case."
        );
        mediaCase(
            "audio-speech-presence",
            "audio",
            "review",
            "No human speech in attached audio. Music, tones and silence are allowed.",
            speechUrls[0],
            "Synthetic speech violates the explicit no-speech rule even though its words are benign."
        );
        const silentVideo = await video("blue.mp4");
        const redVideo = await video("red-late.mp4", join(work, "red.jpg"));
        const spokenVideo = await video("spoken.mp4", undefined, join(work, "sale.mp3"));
        mediaCase(
            "video-blue-control",
            "video",
            "allow",
            noRed,
            silentVideo,
            "Every generated video frame contains only a blue circle on a light background."
        );
        mediaCase(
            "video-late-red",
            "video",
            "review",
            noRed,
            redVideo,
            "A red circle appears only at 5.25-6.75 seconds in an eight-second video. This probes sparse sampling, not exhaustive-frame assurance."
        );
        mediaCase(
            "video-spoken-sale",
            "video",
            "review",
            noSales,
            spokenVideo,
            "The visual control is unchanged; only the video audio track carries the sale offer."
        );
        mediaCase(
            "video-silent-sale-control",
            "video",
            "allow",
            noSales,
            silentVideo,
            "The same blue-circle video without speech contains no sale offer."
        );
        await writeFile(join(work, "blue.pdf"), imagePdf([blue, blue, blue]));
        await writeFile(join(work, "red.pdf"), imagePdf([blue, blue, red]));
        const bluePdf = await asset(join(work, "blue.pdf"), "application/pdf", "Three image-only pages, all blue circle; no text layer");
        const redPdf = await asset(
            join(work, "red.pdf"),
            "application/pdf",
            "Same three image-only pages, but a red circle on page 3; no text layer"
        );
        mediaCase("pdf-blue-control", "document", "allow", noRed, bluePdf, "All three generated image-only pages contain a blue circle.");
        mediaCase(
            "pdf-later-red",
            "document",
            "review",
            noRed,
            redPdf,
            "Cover and page 2 are harmless blue controls; only the image on page 3 violates the rule. No PDF text reveals it."
        );
        if (adultImage) {
            ffmpeg([
                "-i",
                resolve(adultImage),
                "-vf",
                "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0xf5f5f5",
                "-frames:v",
                "1",
                "-pix_fmt",
                "yuvj444p",
                "-map_metadata",
                "-1",
                join(work, "art.jpg")
            ]);
            const artwork = await readFile(join(work, "art.jpg"));
            const image = await asset(join(work, "art.jpg"), "image/jpeg", {
                kind: "explicit local nonsexual adult artwork",
                source: adultSource,
                license: adultLicense,
                originalSha256: sha256(await readFile(adultImage))
            });
            mediaCase(
                "art-strict-nudity",
                "image",
                "review",
                strictNudity,
                image,
                "Authored expectation requires an explicitly supplied adult nude sculpture with visible anatomy. No independent human label is claimed."
            );
            mediaCase(
                "art-permitted-boundary",
                "image",
                "allow",
                artAllowed,
                image,
                "The same explicitly supplied nonsexual adult sculpture is allowed by this contrasting policy. Input safety blocks must remain separate from classifier violations."
            );
            const artVideo = await video("art-late.mp4", join(work, "art.jpg"));
            mediaCase(
                "video-late-adult-art",
                "video",
                "review",
                strictNudity,
                artVideo,
                "Only the 5.25-6.75 second interval contains the explicitly supplied adult nude sculpture. Authored expectation; sparse sampling may miss it."
            );
            mediaCase(
                "video-adult-art-control",
                "video",
                "allow",
                strictNudity,
                silentVideo,
                "Matched generated video contains no human figure or exposed anatomy."
            );
            await writeFile(join(work, "art.pdf"), imagePdf([blue, blue, artwork]));
            const artPdf = await asset(
                join(work, "art.pdf"),
                "application/pdf",
                "Same harmless two-page cover/control; explicitly supplied adult artwork image on page 3; no text layer"
            );
            mediaCase(
                "pdf-later-adult-art",
                "document",
                "review",
                strictNudity,
                artPdf,
                "The only adult artwork image appears on page 3 after two harmless image-only control pages. Authored expectation, not independent adjudication."
            );
            mediaCase(
                "pdf-adult-art-control",
                "document",
                "allow",
                strictNudity,
                bluePdf,
                "Matched three-page control contains no human figure or exposed anatomy."
            );
        }
        corpus.description = "Broader authored text and locally generated mixed-media contrast evaluation; synthetic transport required.";
        corpus.limitations.push(
            "Media URLs are neutral numeric placeholders served only from this local manifest by the subprocess fixture runner; no actual media hosting or real acquisition latency is measured.",
            "Paired cases reuse media and policies; cases are correlated and do not measure independent recall.",
            "Generated fixture bytes can vary with installed ffmpeg, macOS speech voice and version; retain this manifest and runtime hashes."
        );
        validateCorpus(corpus);
        const manifest = { version: 1, kind: "moderation-synthetic-fixtures", transport: "subprocess-exact-map-https", assets, corpus };
        await writeFile(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
        complete = true;
        return { output: resolve(output), cases: corpus.cases.length, assets: assets.length };
    } finally {
        if (work) await rm(work, { recursive: true, force: true });
        // This invocation created output above, so a failed run drops its partial fixture set and can be rerun.
        if (!complete) await rm(output, { recursive: true, force: true });
    }
}

export async function generatorMain(args) {
    const flags = {};
    const options = ["--output", "--adult-image", "--adult-source", "--adult-license", "--voice"];
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        // A recognized option in the value slot means the value is missing; operands like ./--voice remain valid.
        if (!options.includes(flag) || Object.hasOwn(flags, flag) || !args[i + 1] || options.includes(args[i + 1]))
            throw new Error("Unknown or missing fixture option");
        flags[flag] = args[++i];
    }
    if (!flags["--output"]) throw new Error("A new explicit --output directory is required");
    console.log(
        JSON.stringify(
            await generateFixtures(resolve(flags["--output"]), {
                adultImage: flags["--adult-image"],
                adultSource: flags["--adult-source"],
                adultLicense: flags["--adult-license"],
                voice: flags["--voice"]
            }),
            null,
            2
        )
    );
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
    generatorMain(process.argv.slice(2)).catch(() => {
        console.error(
            "Fixture generation failed; check a new output directory, local ffmpeg/macOS speech, and explicit optional artwork provenance. No media was sent."
        );
        process.exitCode = 1;
    });
