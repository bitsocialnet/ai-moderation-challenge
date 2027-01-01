import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPublicMediaAddress, loadMedia } from "../src/media.js";

const { lookupMock, requestMock } = vi.hoisted(() => ({ lookupMock: vi.fn(), requestMock: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("node:https", () => ({ request: requestMock }));

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6YV8AAAAASUVORK5CYII=", "base64");
type Reply = PassThrough & { statusCode: number; headers: Record<string, string>; complete: boolean };

const serve = ({
    bytes = png,
    status = 200,
    headers = { "content-type": "image/png" },
    stream
}: {
    bytes?: Buffer;
    status?: number;
    headers?: Record<string, string>;
    stream?: (reply: Reply) => void;
} = {}) => {
    const reply = Object.assign(new PassThrough(), { statusCode: status, headers, complete: true });
    const client = Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
    requestMock.mockImplementation((_url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => {
        options.signal?.addEventListener("abort", () => {
            reply.destroy();
            client.emit("error", new Error("AbortError"));
        });
        client.end.mockImplementation(() => {
            queueMicrotask(() => {
                callback(reply as unknown as IncomingMessage);
                if (stream) stream(reply);
                else reply.end(bytes);
            });
        });
        return client;
    });
    return { reply, client };
};

beforeEach(() => {
    lookupMock.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    requestMock.mockReset();
});

afterEach(() => vi.useRealTimers());

describe("public media destinations", () => {
    it.each([
        "0.0.0.0",
        "10.1.2.3",
        "100.64.0.1",
        "127.0.0.1",
        "169.254.169.254",
        "172.16.0.1",
        "172.31.255.255",
        "192.0.0.1",
        "192.0.2.5",
        "192.88.99.1",
        "192.168.1.1",
        "198.18.0.1",
        "198.19.255.255",
        "198.51.100.5",
        "203.0.113.5",
        "224.0.0.1",
        "239.255.255.255",
        "240.0.0.1",
        "255.255.255.255",
        "::",
        "::1",
        "fc00::1",
        "fe80::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:8.8.8.8",
        "64:ff9b::7f00:1",
        "2001::1",
        "2001:2::1",
        "2001:db8::1",
        "2002:7f00:1::",
        "3fff::1",
        "not-an-address"
    ])("rejects nonpublic, mapped, transition, or special-use address %s", (address) => {
        expect(isPublicMediaAddress(address)).toBe(false);
    });

    it.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
        "accepts a global address %s",
        (address) => expect(isPublicMediaAddress(address)).toBe(true)
    );

    it.each([
        "not a URL",
        "http://example.com/x.png",
        "file:///tmp/x.png",
        "https://user:secret@example.com/x.png",
        "https://example.com:8443/x.png",
        "https://127.1/x.png",
        "https://0x7f000001/x.png",
        "https://2130706433/x.png",
        "https://[::1]/x.png",
        "https://[::ffff:7f00:1]/x.png",
        "https://169.254.169.254/latest/meta-data/"
    ])("rejects unsafe URL before any network operation: %s", async (url) => {
        await expect(loadMedia(url)).rejects.toThrow(/Media/);
        expect(lookupMock).not.toHaveBeenCalled();
        expect(requestMock).not.toHaveBeenCalled();
    });

    it("rejects DNS answers containing even one nonpublic address", async () => {
        lookupMock.mockResolvedValue([
            { address: "8.8.8.8", family: 4 },
            { address: "10.0.0.1", family: 4 }
        ]);
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("not a public address");
        expect(requestMock).not.toHaveBeenCalled();
    });

    it("rejects DNS without addresses", async () => {
        lookupMock.mockResolvedValue([]);
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("not a public address");
        expect(requestMock).not.toHaveBeenCalled();
    });

    it("pins the validated DNS result while retaining the URL host for HTTPS", async () => {
        serve();
        await loadMedia("https://media.example/x.png?signature=private");
        expect(lookupMock).toHaveBeenCalledExactlyOnceWith("media.example", { all: true, verbatim: true });
        const [url, options] = requestMock.mock.calls[0] as [URL, RequestOptions];
        expect(url.hostname).toBe("media.example");
        expect(options).toMatchObject({ method: "GET", agent: false, family: 4, autoSelectFamily: false });
        expect(options.headers).not.toHaveProperty("authorization");
        expect(options.headers).not.toHaveProperty("cookie");
        // Wikimedia rejects anonymous HTTP clients; identify the app without user/private state.
        expect(options.headers).toHaveProperty(
            "user-agent",
            "BitsocialMediaModeration (+https://github.com/bitsocialnet/ai-moderation-challenge)"
        );
        const callback = vi.fn();
        options.lookup!("media.example", {}, callback);
        expect(callback).toHaveBeenLastCalledWith(null, "8.8.8.8", 4);
        options.lookup!("media.example", { all: true }, callback);
        expect(callback).toHaveBeenLastCalledWith(null, [{ address: "8.8.8.8", family: 4 }]);
        expect(lookupMock).toHaveBeenCalledTimes(1);
    });

    it("handles literal public IPs without a resolver lookup", async () => {
        serve();
        await loadMedia("https://8.8.8.8/x.png");
        expect(lookupMock).not.toHaveBeenCalled();
    });
});

describe("bounded direct media loading", () => {
    it("returns exact bytes and a content digest without retaining the source URL", async () => {
        serve({ headers: { "content-type": "image/png; charset=binary", "content-length": String(png.length) } });
        expect(await loadMedia("https://media.example/x.png?token=private")).toEqual({
            type: "image",
            mimeType: "image/png",
            data: png.toString("base64"),
            byteLength: png.length,
            sha256: createHash("sha256").update(png).digest("hex")
        });
    });

    it.each([
        ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image", "image/jpeg"],
        ["image/gif", Buffer.from("GIF89a1234567"), "image", "image/gif"],
        ["image/webp", Buffer.from("RIFF1234WEBP"), "image", "image/webp"],
        ["video/mp4", Buffer.from("0000ftypisom"), "video", "video/mp4"],
        ["video/webm", Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.from("webm")]), "video", "video/webm"],
        ["audio/x-wav", Buffer.from("RIFF1234WAVE"), "audio", "audio/wav"],
        ["audio/mpeg", Buffer.from("ID3abcdefg"), "audio", "audio/mp3"],
        ["audio/mp3", Buffer.from([0xff, 0xfb, 0x90, 0x64]), "audio", "audio/mp3"],
        ["audio/ogg", Buffer.concat([Buffer.from("OggS\0"), Buffer.alloc(22), Buffer.from("OpusHead")]), "audio", "audio/ogg"],
        ["application/pdf", Buffer.from("%PDF-1.7\n"), "document", "application/pdf"]
    ])("recognizes the basic signature of %s", async (mime, bytes, type, mimeType) => {
        serve({ bytes: bytes as Buffer, headers: { "content-type": mime as string } });
        expect(await loadMedia("https://media.example/file")).toMatchObject({ type, mimeType });
    });

    it.each([301, 302, 307, 308])("rejects HTTP %s redirects without fetching the destination", async (status) => {
        const { client, reply } = serve({ status, headers: { location: "https://127.0.0.1/private" } });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("redirects");
        expect(requestMock).toHaveBeenCalledTimes(1);
        expect(client.destroy).toHaveBeenCalled();
        expect(reply.destroyed).toBe(true);
    });

    it.each([204, 206, 403, 404, 500])("rejects unsuccessful or partial HTTP %s responses", async (status) => {
        serve({ status });
        await expect(loadMedia("https://media.example/x.png")).rejects.toMatchObject({
            message: expect.stringContaining("unsuccessful"),
            unavailable: true
        });
    });

    it.each(["text/html", "application/octet-stream", "image/svg+xml", "constructor"])("rejects unsupported type %s", async (mime) => {
        serve({ headers: { "content-type": mime } });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("unsupported");
    });

    it("rejects absent content type", async () => {
        serve({ headers: {} });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("unsupported");
    });

    it("rejects content type that disagrees with bytes", async () => {
        serve({ bytes: Buffer.from("<html>not an image</html>") });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("do not match");
    });

    it("compares signature bytes exactly, without dropping their high bit", async () => {
        serve({ bytes: Buffer.concat([Buffer.from([0xc7]), Buffer.from("IF89a1234567")]), headers: { "content-type": "image/gif" } });
        await expect(loadMedia("https://media.example/x.gif")).rejects.toThrow("do not match");
    });

    it("rejects a compressed response instead of decompressing an unbounded body", async () => {
        serve({ headers: { "content-type": "image/png", "content-encoding": "gzip" } });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("Compressed");
    });

    it.each(["1001", "-1", "invalid", "9007199254740992"])("rejects oversized or malformed declared length %s", async (length) => {
        serve({ headers: { "content-type": "image/png", "content-length": length } });
        await expect(loadMedia("https://media.example/x.png", { maxBytes: 1000 })).rejects.toMatchObject({
            message: expect.stringContaining("size limit"),
            unavailable: false
        });
    });

    it("caps streamed bodies even when content length is absent", async () => {
        const { client, reply } = serve({
            stream: (body) => {
                body.write(png);
                body.write(Buffer.alloc(1001));
            }
        });
        await expect(loadMedia("https://media.example/x.png", { maxBytes: 1000 })).rejects.toThrow("size limit");
        expect(reply.destroyed).toBe(true);
        expect(client.destroy).toHaveBeenCalled();
    });

    it("rejects mismatched declared length", async () => {
        serve({ headers: { "content-type": "image/png", "content-length": String(png.length + 1) } });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("incomplete");
    });

    it("rejects a response marked incomplete even without a content length", async () => {
        serve({
            stream: (body) => {
                body.complete = false;
                body.end(png);
            }
        });
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow("incomplete");
    });

    it("retains exact bytes across collection block boundaries", async () => {
        const bytes = Buffer.concat([png, Buffer.alloc(150_000, 7)]);
        serve({ bytes });
        const result = await loadMedia("https://media.example/x.png", { maxBytes: bytes.length });
        expect(Buffer.from(result.data, "base64")).toEqual(bytes);
        expect(result.byteLength).toBe(bytes.length);
        expect(result.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    });

    it("the deadline includes DNS resolution and never starts a late connection", async () => {
        vi.useFakeTimers();
        let finishDns!: (addresses: Array<{ address: string; family: number }>) => void;
        lookupMock.mockReturnValue(
            new Promise((resolve) => {
                finishDns = resolve;
            })
        );
        const result = loadMedia("https://media.example/x.png", { timeoutMs: 100 });
        const assertion = expect(result).rejects.toThrow("timed out");
        await vi.advanceTimersByTimeAsync(100);
        await assertion;
        finishDns([{ address: "8.8.8.8", family: 4 }]);
        await Promise.resolve();
        expect(requestMock).not.toHaveBeenCalled();
    });

    it("keeps timed-out lookups counted until they settle, so a stalled resolver cannot pile up lookups", async () => {
        vi.useFakeTimers();
        const finish: Array<(addresses: Array<{ address: string; family: number }>) => void> = [];
        lookupMock.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
        const stalled = Array.from({ length: 4 }, () => loadMedia("https://media.example/x.png", { timeoutMs: 100 }));
        const assertions = stalled.map((result) => expect(result).rejects.toThrow("timed out"));
        await vi.advanceTimersByTimeAsync(100);
        await Promise.all(assertions);
        await expect(loadMedia("https://media.example/x.png")).rejects.toThrow(/^Media host lookup is busy$/);
        expect(lookupMock).toHaveBeenCalledTimes(4);

        for (const resolve of finish) resolve([{ address: "8.8.8.8", family: 4 }]);
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();
        lookupMock.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
        serve();
        expect(await loadMedia("https://media.example/x.png")).toMatchObject({ mimeType: "image/png" });
    });

    it("the deadline aborts an incomplete response body", async () => {
        vi.useFakeTimers();
        const { reply } = serve({ stream: (body) => body.write(png) });
        const result = loadMedia("https://media.example/x.png", { timeoutMs: 100 });
        const assertion = expect(result).rejects.toThrow("timed out");
        await vi.advanceTimersByTimeAsync(100);
        await assertion;
        expect(reply.destroyed).toBe(true);
    });

    it("does not expose raw resolver or transport errors", async () => {
        lookupMock.mockRejectedValue(new Error("failed https://media.example/private?token=secret"));
        await expect(loadMedia("https://media.example/private?token=secret")).rejects.toMatchObject({
            message: "Media download failed",
            unavailable: true
        });
    });

    it("does not expose raw response body errors", async () => {
        serve({ stream: (body) => body.destroy(new Error("body failed: secret request and payload")) });
        await expect(loadMedia("https://media.example/private?token=secret")).rejects.toThrow(/^Media download failed$/);
    });

    it("does not expose synchronous transport errors", async () => {
        requestMock.mockImplementation(() => {
            throw new Error("TLS failed: secret request URL");
        });
        await expect(loadMedia("https://media.example/private?token=secret")).rejects.toThrow(/^Media download failed$/);
    });

    it.each([{ maxBytes: 0 }, { maxBytes: Infinity }, { timeoutMs: -1 }, { timeoutMs: 1.5 }])(
        "validates caller limits %j",
        async (options) => {
            await expect(loadMedia("https://media.example/x.png", options)).rejects.toThrow("positive integers");
            expect(requestMock).not.toHaveBeenCalled();
        }
    );
});
