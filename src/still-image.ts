import type { MediaAsset } from "./media.js";

// Admission already checks the MIME type and signature. Here we additionally require
// one image, rejecting animated containers, concatenation and ambiguous boundaries.
function singleGif(bytes: Buffer): boolean {
    if (bytes.length < 14) return false;
    let offset = 13;
    const colorTableSize = (flags: number) => (flags & 128 ? 3 * (2 << (flags & 7)) : 0);
    offset += colorTableSize(bytes[10]!);
    let seen = false;
    while (offset < bytes.length) {
        const marker = bytes[offset++];
        if (marker === 0x3b) return seen && offset === bytes.length;
        if (marker === 0x21) {
            // Plain Text Extensions can render a separate graphic.
            if (bytes[offset++] === 1) return false;
        } else if (marker === 0x2c && !seen && offset + 10 <= bytes.length) {
            seen = true;
            offset += 10 + colorTableSize(bytes[offset + 8]!);
        } else return false;
        while (offset < bytes.length) {
            const size = bytes[offset++]!;
            if (size === 0) break;
            offset += size;
        }
    }
    return false;
}

function singleJpeg(bytes: Buffer): boolean {
    if (bytes.readUInt16BE(0) !== 0xffd8) return false;
    let offset = 2,
        scanned = false;
    while (offset < bytes.length) {
        if (bytes[offset++] !== 0xff) return false;
        while (bytes[offset] === 0xff) offset++;
        const marker = bytes[offset++];
        if (marker === 0xd9) return scanned && offset === bytes.length;
        if (!marker || marker === 0xd8 || offset + 2 > bytes.length) return false;
        const size = bytes.readUInt16BE(offset);
        if (size < 2 || offset + size > bytes.length) return false;
        if (marker === 0xe2 && bytes.toString("latin1", offset + 2, offset + 6) === "MPF\0") return false;
        offset += size;
        if (marker === 0xda) {
            scanned = true;
            for (;;) {
                offset = bytes.indexOf(0xff, offset);
                if (offset < 0) return false;
                while (bytes[offset + 1] === 0xff) offset++;
                const next = bytes[offset + 1];
                if (next !== 0 && !(next !== undefined && next >= 0xd0 && next <= 0xd7)) break;
                offset += 2;
            }
        }
    }
    return false;
}

export function isStillImage(asset: MediaAsset): boolean {
    if (asset.type !== "image") return false;
    const bytes = Buffer.from(asset.data, "base64");
    if (bytes.length < 12) return false;
    if (asset.mimeType === "image/jpeg") return singleJpeg(bytes);
    if (asset.mimeType === "image/gif") return singleGif(bytes);
    const png = asset.mimeType === "image/png";
    if (!png && (asset.mimeType !== "image/webp" || bytes.readUInt32LE(4) + 8 !== bytes.length)) return false;
    let offset = png ? 8 : 12,
        hasPixels = false;
    while (offset + (png ? 12 : 8) <= bytes.length) {
        const size = png ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset + 4);
        const nameOffset = offset + (png ? 4 : 0);
        const name = bytes.toString("latin1", nameOffset, nameOffset + 4);
        if (["acTL", "fcTL", "fdAT", "ANIM", "ANMF"].includes(name)) return false;
        if (!png && name === "VP8X" && bytes[offset + 8]! & 2) return false;
        offset += png ? size + 12 : size + (size % 2) + 8;
        if (png && name === "IEND") return size === 0 && hasPixels && offset === bytes.length;
        if (png && name === "IDAT") hasPixels = true;
        if (!png && (name === "VP8 " || name === "VP8L")) {
            if (hasPixels) return false;
            hasPixels = true;
        }
    }
    return !png && hasPixels && offset === bytes.length;
}
