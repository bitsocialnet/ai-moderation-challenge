import { deflateSync } from "node:zlib";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import type { MediaAsset } from "./media.js";

// Most reviewers read still images only. GIFs are sampled into PNG frames here; anything else a reviewer cannot see must
// be reported as unchecked, so the caller can ask one that can.
export const MAX_GIF_FRAMES = 8;
const MAX_CANVAS_PIXELS = 8_000_000;
// Shared by every GIF in a publication, so a small file cannot expand into minutes of decoding or gigabytes of frames.
const MAX_DECODED_PIXELS = 250_000_000;
const FRAME_SETUP_PIXELS = 4_096;
const MAX_SAMPLED_PIXELS = 32_000_000;

export type ReviewerImage = { mimeType: string; data: string };

// Messages are fixed strings, so moderators may see them.
export class UncheckableMediaError extends Error {
    constructor(
        readonly detail: string,
        /** Set only when the file's type is the problem. Broken or oversized files stay held, or they would dodge the check. */
        readonly asset?: MediaAsset
    ) {
        super(`The reviewer could not check the supplied media (${detail})`);
        this.name = "UncheckableMediaError";
    }
}

type Budget = { decodedPixels: number; sampledPixels: number };
type GifFrame = {
    left: number;
    top: number;
    width: number;
    height: number;
    interlaced: boolean;
    disposal: number;
    transparentIndex: number;
    palette: Buffer | undefined;
    dataOffset: number;
};

const damagedGif = () => new UncheckableMediaError("a GIF could not be decoded");
const oversizedGif = () => new UncheckableMediaError("a GIF is too large to decode");

const colorTableBytes = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

const skipSubBlocks = (bytes: Buffer, start: number) => {
    let offset = start;
    while (offset < bytes.length) {
        const size = bytes[offset++]!;
        if (size === 0) return offset;
        offset += size;
    }
    // Truncated files still show their earlier frames in clients.
    return bytes.length;
};

const parseGif = (bytes: Buffer) => {
    if (bytes.length < 13) throw damagedGif();
    const width = bytes.readUInt16LE(6);
    const height = bytes.readUInt16LE(8);
    if (!width || !height) throw damagedGif();
    if (width * height > MAX_CANVAS_PIXELS) throw oversizedGif();
    let offset = 13;
    const globalSize = colorTableBytes(bytes[10]!);
    const globalPalette = globalSize ? bytes.subarray(offset, offset + globalSize) : undefined;
    offset += globalSize;

    const frames: GifFrame[] = [];
    let disposal = 0;
    let transparentIndex = -1;
    while (offset < bytes.length) {
        const marker = bytes[offset++];
        if (marker === 0x3b) break;
        if (marker === 0x21) {
            if (bytes[offset] === 0xf9 && bytes[offset + 1] === 4 && offset + 6 <= bytes.length) {
                const flags = bytes[offset + 2]!;
                disposal = (flags >> 2) & 7;
                transparentIndex = flags & 1 ? bytes[offset + 5]! : -1;
            }
            offset = skipSubBlocks(bytes, offset + 1);
            continue;
        }
        if (marker !== 0x2c || offset + 9 >= bytes.length) break;
        const flags = bytes[offset + 8]!;
        const localSize = colorTableBytes(flags);
        const paletteOffset = offset + 9;
        const dataOffset = paletteOffset + localSize;
        frames.push({
            left: bytes.readUInt16LE(offset),
            top: bytes.readUInt16LE(offset + 2),
            width: bytes.readUInt16LE(offset + 4),
            height: bytes.readUInt16LE(offset + 6),
            interlaced: Boolean(flags & 0x40),
            disposal,
            transparentIndex,
            palette: localSize ? bytes.subarray(paletteOffset, dataOffset) : globalPalette,
            dataOffset
        });
        disposal = 0;
        transparentIndex = -1;
        offset = skipSubBlocks(bytes, dataOffset + 1);
    }
    if (!frames.length) throw damagedGif();
    return { width, height, frames };
};

const decodeIndexes = (bytes: Buffer, frame: GifFrame) => {
    const minCodeSize = bytes[frame.dataOffset]!;
    if (!(minCodeSize >= 1 && minCodeSize <= 11)) throw damagedGif();
    const output = new Uint8Array(frame.width * frame.height);
    const prefix = new Uint16Array(4096);
    const suffix = new Uint8Array(4096);
    const stack = new Uint8Array(4097);
    const clear = 1 << minCodeSize;
    for (let code = 0; code < clear; code++) suffix[code] = code;
    let next = clear + 2;
    let codeSize = minCodeSize + 1;
    let previous = -1;
    let first = 0;
    let written = 0;
    let bits = 0;
    let bitCount = 0;
    let offset = frame.dataOffset + 1;
    let remaining = 0;
    while (written < output.length) {
        while (bitCount < codeSize) {
            if (remaining === 0) {
                remaining = bytes[offset++] ?? 0;
                if (remaining === 0) return { output, written };
            }
            if (offset >= bytes.length) return { output, written };
            bits |= bytes[offset++]! << bitCount;
            bitCount += 8;
            remaining--;
        }
        let code = bits & ((1 << codeSize) - 1);
        bits >>>= codeSize;
        bitCount -= codeSize;
        if (code === clear) {
            next = clear + 2;
            codeSize = minCodeSize + 1;
            previous = -1;
            continue;
        }
        if (code === clear + 1) break;
        const current = code;
        let depth = 0;
        if (previous === -1) {
            if (code >= clear) throw damagedGif();
        } else if (code >= next) {
            if (code > next) throw damagedGif();
            stack[depth++] = first;
            code = previous;
        }
        while (code >= clear) {
            stack[depth++] = suffix[code]!;
            code = prefix[code]!;
        }
        first = suffix[code]!;
        stack[depth++] = first;
        while (depth > 0 && written < output.length) output[written++] = stack[--depth]!;
        if (previous !== -1 && next < 4096) {
            prefix[next] = previous;
            suffix[next] = first;
            next++;
            if (next === 1 << codeSize && codeSize < 12) codeSize++;
        }
        previous = current;
    }
    return { output, written };
};

const INTERLACE_PASSES = [
    [0, 8],
    [4, 8],
    [2, 4],
    [1, 2]
] as const;

const getRowOrder = ({ height, interlaced }: GifFrame) => {
    const rows: number[] = [];
    if (!interlaced) for (let row = 0; row < height; row++) rows.push(row);
    else for (const [start, step] of INTERLACE_PASSES) for (let row = start; row < height; row += step) rows.push(row);
    return rows;
};

// `canvas` holds RGB pixels. Clients differ on the page behind transparent areas; white is used here.
const drawFrame = (canvas: Buffer, canvasWidth: number, canvasHeight: number, frame: GifFrame, bytes: Buffer) => {
    const { palette } = frame;
    if (!palette) throw damagedGif();
    const { output, written } = decodeIndexes(bytes, frame);
    const rows = getRowOrder(frame);
    for (let index = 0; index < written; index++) {
        const color = output[index]!;
        if (color === frame.transparentIndex) continue;
        const x = frame.left + (index % frame.width);
        const y = frame.top + rows[Math.floor(index / frame.width)]!;
        if (x >= canvasWidth || y >= canvasHeight || color * 3 + 2 >= palette.length) continue;
        const target = (y * canvasWidth + x) * 3;
        canvas[target] = palette[color * 3]!;
        canvas[target + 1] = palette[color * 3 + 1]!;
        canvas[target + 2] = palette[color * 3 + 2]!;
    }
};

const clearFrame = (canvas: Buffer, canvasWidth: number, canvasHeight: number, frame: GifFrame) => {
    const left = Math.min(frame.left, canvasWidth);
    const right = Math.min(frame.left + frame.width, canvasWidth);
    for (let y = frame.top; y < Math.min(frame.top + frame.height, canvasHeight); y++)
        canvas.fill(255, (y * canvasWidth + left) * 3, (y * canvasWidth + right) * 3);
};

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value;
});

// zlib.crc32 needs Node 22.2, and this package supports every Node 22.
const crc32 = (bytes: Buffer) => {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
};

const pngChunk = (type: string, data: Buffer) => {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(type, 4, "latin1");
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
    return chunk;
};

const encodePng = (rgb: Buffer, width: number, height: number) => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const stride = width * 3;
    const rows = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) rgb.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    return Buffer.concat([
        Buffer.from("89504e470d0a1a0a", "hex"),
        pngChunk("IHDR", header),
        pngChunk("IDAT", deflateSync(rows, { level: 3 })),
        pngChunk("IEND", Buffer.alloc(0))
    ]);
};

const sampleGif = async (bytes: Buffer, budget: Budget): Promise<ReviewerImage[]> => {
    const { width, height, frames } = parseGif(bytes);
    const count = Math.min(frames.length, MAX_GIF_FRAMES);
    const sampled = new Set(
        Array.from({ length: count }, (_, i) => (count === 1 ? 0 : Math.round((i * (frames.length - 1)) / (count - 1))))
    );
    budget.sampledPixels += sampled.size * width * height;
    // Disposal 3 saves and restores the whole canvas, and every frame has a fixed setup cost however small it is.
    for (const frame of frames) {
        const area = frame.width * frame.height;
        // Browsers can enlarge the canvas to show such a frame, so cropping it could hide what readers see.
        if (frame.left + frame.width > width || frame.top + frame.height > height)
            throw new UncheckableMediaError("a GIF frame extends past its canvas");
        const disposalCost = frame.disposal === 3 ? width * height * 2 : frame.disposal === 2 ? area : 0;
        budget.decodedPixels += FRAME_SETUP_PIXELS + area + disposalCost;
    }
    if (budget.sampledPixels > MAX_SAMPLED_PIXELS || budget.decodedPixels > MAX_DECODED_PIXELS) throw oversizedGif();

    const canvas = Buffer.alloc(width * height * 3, 255);
    const images: ReviewerImage[] = [];
    let saved: Buffer | undefined;
    for (const [index, frame] of frames.entries()) {
        if (frame.disposal === 3) {
            saved ??= Buffer.allocUnsafe(canvas.length);
            canvas.copy(saved);
        }
        drawFrame(canvas, width, height, frame, bytes);
        if (sampled.has(index)) images.push({ mimeType: "image/png", data: encodePng(canvas, width, height).toString("base64") });
        if (frame.disposal === 2) clearFrame(canvas, width, height, frame);
        else if (frame.disposal === 3) saved!.copy(canvas);
        // The node serves other communities from this thread.
        await yieldToEventLoop();
    }
    return images;
};

// Walks real chunk boundaries: the same letters inside pixel data or a text chunk do not make a file animated.
const isAnimated = (bytes: Buffer, mimeType: string) => {
    const png = mimeType === "image/png";
    if (!png && mimeType !== "image/webp") return false;
    let offset = png ? 8 : 12;
    while (offset + 8 <= bytes.length) {
        const size = png ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset + 4);
        const nameOffset = png ? offset + 4 : offset;
        const name = bytes.toString("latin1", nameOffset, nameOffset + 4);
        if (name === "acTL" || name === "ANMF") return true;
        if (name === "VP8X" && (bytes[offset + 8] ?? 0) & 2) return true;
        // An animated PNG declares itself before its first image data.
        if (name === "IDAT") return false;
        offset += png ? size + 12 : size + (size % 2) + 8;
    }
    return false;
};

// Gemini takes video, audio and PDF files where other providers only take images.
export const opensEveryMediaType = (apiUrl: string) => new URL(apiUrl).hostname === "generativelanguage.googleapis.com";

const getAssetImages = async (asset: MediaAsset, budget: Budget, everyType: boolean): Promise<ReviewerImage[]> => {
    const file = { mimeType: asset.mimeType, data: asset.data };
    if (asset.type !== "image") {
        if (!everyType) throw new UncheckableMediaError(`the reviewer cannot open ${asset.type} files`, asset);
        return [file];
    }
    const bytes = Buffer.from(asset.data, "base64");
    if (asset.mimeType === "image/gif") return sampleGif(bytes, budget);
    if (isAnimated(bytes, asset.mimeType)) throw new UncheckableMediaError("the reviewer cannot open animated PNG or WebP files", asset);
    return [file];
};

export const getReviewerImages = async (media: MediaAsset[], { everyType = false } = {}): Promise<ReviewerImage[]> => {
    const budget: Budget = { decodedPixels: 0, sampledPixels: 0 };
    const images: ReviewerImage[] = [];
    for (const asset of media) {
        images.push(...(await getAssetImages(asset, budget, everyType)));
    }
    return images;
};
