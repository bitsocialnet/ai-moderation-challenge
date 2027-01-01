import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { TcpSocketConnectOpts } from "node:net";

export const DEFAULT_MEDIA_MAX_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MEDIA_TIMEOUT_MS = 10_000;

export type MediaAsset = {
    type: "image" | "video" | "audio" | "document";
    mimeType: string;
    data: string;
    sha256: string;
    byteLength: number;
};

// Messages are fixed strings without URLs or remote details, so moderators may see them.
// `unavailable` marks a file that could not be fetched, unlike one that was refused for what it is.
class MediaLoadError extends Error {
    constructor(
        message: string,
        readonly unavailable = false
    ) {
        super(message);
        this.name = "MediaLoadError";
    }
}

// A lookup keeps a libuv thread after its download times out. Capping lookups that have not settled, at the
// challenge's media inspection limit, keeps a stalled resolver from filling the threadpool fs calls share.
const MAX_PENDING_LOOKUPS = 4;
let pendingLookups = 0;

const lookupPublicHost = (hostname: string) => {
    if (pendingLookups >= MAX_PENDING_LOOKUPS) throw new MediaLoadError("Media host lookup is busy", true);
    pendingLookups++;
    return lookup(hostname, { all: true, verbatim: true }).finally(() => pendingLookups--);
};

const excludedAddresses = new BlockList();
for (const [address, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
] as const) {
    excludedAddresses.addSubnet(address, prefix, "ipv4");
}
// IPv6 must be global unicast, excluding special-use/tunnelling/documentation ranges.
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["3fff::", 20]
] as const) {
    excludedAddresses.addSubnet(address, prefix, "ipv6");
}

export const isPublicMediaAddress = (address: string): boolean => {
    const family = isIP(address);
    if (family === 4) return !excludedAddresses.check(address, "ipv4");
    if (family === 6) return globalIpv6.check(address, "ipv6") && !excludedAddresses.check(address, "ipv6");
    return false;
};

const mimeTypes: Record<string, { type: MediaAsset["type"]; mimeType: string; matches: (bytes: Buffer) => boolean }> = {
    "image/png": {
        type: "image",
        mimeType: "image/png",
        matches: (bytes) =>
            bytes.length >= 33 &&
            bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
            bytes.toString("latin1", 12, 16) === "IHDR"
    },
    "image/jpeg": {
        type: "image",
        mimeType: "image/jpeg",
        matches: (bytes) => bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    },
    "image/gif": {
        type: "image",
        mimeType: "image/gif",
        matches: (bytes) => bytes.length >= 13 && ["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6))
    },
    "image/webp": {
        type: "image",
        mimeType: "image/webp",
        matches: (bytes) => bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP"
    },
    "video/mp4": {
        type: "video",
        mimeType: "video/mp4",
        matches: (bytes) => bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp"
    },
    "video/webm": {
        type: "video",
        mimeType: "video/webm",
        matches: (bytes) =>
            bytes.length >= 8 &&
            bytes.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex")) &&
            bytes.subarray(4, 512).includes(Buffer.from("webm"))
    },
    "audio/wav": {
        type: "audio",
        mimeType: "audio/wav",
        matches: (bytes) => bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WAVE"
    },
    "audio/mpeg": {
        type: "audio",
        mimeType: "audio/mp3",
        matches: (bytes) =>
            (bytes.length >= 10 && bytes.toString("latin1", 0, 3) === "ID3") ||
            (bytes.length >= 4 &&
                bytes[0] === 0xff &&
                (bytes[1] & 0xe0) === 0xe0 &&
                (bytes[1] & 6) !== 0 &&
                (bytes[1] & 0x18) !== 8 &&
                (bytes[2] & 0xf0) !== 0xf0 &&
                (bytes[2] & 0x0c) !== 0x0c)
    },
    "audio/ogg": {
        type: "audio",
        mimeType: "audio/ogg",
        matches: (bytes) =>
            bytes.length >= 27 &&
            bytes.toString("latin1", 0, 4) === "OggS" &&
            bytes[4] === 0 &&
            ["OpusHead", "vorbis", "Speex", "fLaC"].some((codec) => bytes.subarray(5, 512).includes(Buffer.from(codec)))
    },
    "application/pdf": {
        type: "document",
        mimeType: "application/pdf",
        matches: (bytes) => bytes.length >= 8 && bytes.toString("latin1", 0, 5) === "%PDF-"
    }
};
mimeTypes["image/jpg"] = mimeTypes["image/jpeg"];
mimeTypes["audio/mp3"] = mimeTypes["audio/mpeg"];
mimeTypes["audio/x-wav"] = mimeTypes["audio/wav"];

const readMedia = async (response: IncomingMessage, maxBytes: number): Promise<MediaAsset> => {
    if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400)
        throw new MediaLoadError("Media redirects are not supported");
    if (response.statusCode !== 200) throw new MediaLoadError("Media server returned an unsuccessful response", true);
    const encoding = response.headers["content-encoding"];
    if (encoding && encoding.toLowerCase() !== "identity") throw new MediaLoadError("Compressed media responses are not supported");
    const mime = response.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    const format = mime && Object.hasOwn(mimeTypes, mime) ? mimeTypes[mime] : undefined;
    if (!format) throw new MediaLoadError("Media content type is unsupported");
    const length = response.headers["content-length"];
    if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > maxBytes)) {
        throw new MediaLoadError("Media response exceeds the size limit or has an invalid length");
    }
    const chunks: Buffer[] = [];
    let block: Buffer | undefined;
    let blockLength = 0;
    let byteLength = 0;
    for await (const chunk of response) {
        if (!Buffer.isBuffer(chunk)) throw new MediaLoadError("Media response was not binary");
        byteLength += chunk.length;
        if (byteLength > maxBytes) throw new MediaLoadError("Media response exceeds the size limit");
        // Fixed-size blocks bound allocation overhead even if a server emits millions of tiny chunks.
        let offset = 0;
        while (offset < chunk.length) {
            if (!block) block = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes));
            const copied = chunk.copy(block, blockLength, offset);
            blockLength += copied;
            offset += copied;
            if (blockLength === block.length) {
                chunks.push(block);
                block = undefined;
                blockLength = 0;
            }
        }
    }
    if (!response.complete || (length !== undefined && Number(length) !== byteLength))
        throw new MediaLoadError("Media response was incomplete", true);
    if (blockLength) chunks.push(block!.subarray(0, blockLength));
    const bytes = Buffer.concat(chunks, byteLength);
    if (!format.matches(bytes)) throw new MediaLoadError("Media contents do not match the declared format");
    return {
        type: format.type,
        mimeType: format.mimeType,
        data: bytes.toString("base64"),
        sha256: createHash("sha256").update(bytes).digest("hex"),
        byteLength
    };
};

export const loadMedia = async (
    value: string,
    { maxBytes = DEFAULT_MEDIA_MAX_BYTES, timeoutMs = DEFAULT_MEDIA_TIMEOUT_MS }: { maxBytes?: number; timeoutMs?: number } = {}
): Promise<MediaAsset> => {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
        throw new MediaLoadError("Media limits must be positive integers");
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new MediaLoadError("Media URL is invalid");
    }
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
        throw new MediaLoadError("Media URL must use public HTTPS without credentials or a custom port");
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const ipFamily = isIP(hostname);
    if (ipFamily && !isPublicMediaAddress(hostname)) throw new MediaLoadError("Media destination is not a public address");

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new MediaLoadError("Media download timed out", true));
        }, timeoutMs);
        timer.unref?.();
    });
    const download = async () => {
        const addresses = ipFamily ? [{ address: hostname, family: ipFamily }] : await lookupPublicHost(hostname);
        if (controller.signal.aborted) throw new MediaLoadError("Media download timed out", true);
        if (!addresses.length || addresses.some(({ address }) => !isPublicMediaAddress(address))) {
            throw new MediaLoadError("Media destination is not a public address");
        }
        const address = addresses[0];
        return new Promise<MediaAsset>((resolve, reject) => {
            // HTTPS forwards TCP connection options, but its installed type omits autoSelectFamily.
            const requestOptions: RequestOptions & Pick<TcpSocketConnectOpts, "autoSelectFamily"> = {
                method: "GET",
                agent: false,
                family: address.family,
                autoSelectFamily: false,
                // The original hostname still determines TLS verification, SNI, and the Host header.
                // A fresh connection and pinned lookup prevent rebinding after address validation.
                lookup: (_hostname, options, callback) => {
                    if (options.all) callback(null, [address]);
                    else callback(null, address.address, address.family);
                },
                signal: controller.signal,
                maxHeaderSize: 16 * 1024,
                headers: {
                    accept: Object.keys(mimeTypes).join(", "),
                    "accept-encoding": "identity",
                    "user-agent": "BitsocialMediaModeration (+https://github.com/bitsocialnet/ai-moderation-challenge)"
                }
            };
            const connection = request(url, requestOptions, (response) => {
                void readMedia(response, maxBytes).then(resolve, (error: unknown) => {
                    response.destroy();
                    connection.destroy();
                    reject(error);
                });
            });
            connection.on("error", reject);
            connection.end();
        });
    };
    try {
        return await Promise.race([download(), deadline]);
    } catch (error) {
        // Resolver, TLS, and socket errors can contain private URLs or response details.
        if (controller.signal.aborted) throw new MediaLoadError("Media download timed out", true);
        throw error instanceof MediaLoadError ? error : new MediaLoadError("Media download failed", true);
    } finally {
        clearTimeout(timer);
    }
};
