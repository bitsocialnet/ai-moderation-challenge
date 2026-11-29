import { describe, expect, it } from "vitest";
import { getMediaUrls } from "../src/media-targets.js";

describe("publication media targets", () => {
    it("collects the primary link, every gallery file, and content links regardless of author tags or URL extensions", () => {
        expect(
            getMediaUrls({
                link: { url: "https://files.example/download?id=1" },
                gallery: [
                    { url: "https://files.example/second", htmlTagName: "a" },
                    { url: "https://files.example/third.mp4", htmlTagName: "img" },
                    { url: "https://files.example/fourth.mp3" }
                ],
                content: "https://video.example/watch?v=5 and https://files.example/scan.pdf"
            })
        ).toEqual([
            "https://files.example/download?id=1",
            "https://files.example/second",
            "https://files.example/third.mp4",
            "https://files.example/fourth.mp3",
            "https://video.example/watch?v=5",
            "https://files.example/scan.pdf"
        ]);
    });

    it("checks content-only replies and edits, including Markdown, bare links, and spoiler links", () => {
        expect(
            getMediaUrls({
                content:
                    "[file](https://files.example/a.png) ![image](https://files.example/b.webp) " +
                    "[spoiler]https://files.example/c.webm[/spoiler] <https://files.example/d.wav> " +
                    "`https://files.example/e.pdf`"
            })
        ).toEqual([
            "https://files.example/a.png",
            "https://files.example/b.webp",
            "https://files.example/c.webm",
            "https://files.example/d.wav",
            "https://files.example/e.pdf%60"
        ]);
    });

    it("trims sentence punctuation and surrounding parentheses without removing balanced filename parentheses", () => {
        expect(
            getMediaUrls({
                content: 'See (https://files.example/a.png), (https://files.example/scan_(2).pdf). "https://files.example/b.mp4"!'
            })
        ).toEqual(["https://files.example/a.png", "https://files.example/scan_(2).pdf", "https://files.example/b.mp4"]);
    });

    it("preserves path and query punctuation in explicit Markdown destinations", () => {
        expect(
            getMediaUrls({
                content:
                    "[https://files.example/label.jpg]( https://files.example/asset.png. ) " +
                    "[file](https://files.example/scan_%282%29.pdf?variant[0]=2!) " +
                    "[file](<https://files.example/clip.mp4?variant=2,>)"
            })
        ).toEqual([
            "https://files.example/label.jpg",
            "https://files.example/asset.png.",
            "https://files.example/scan_%282%29.pdf?variant[0]=2!",
            "https://files.example/clip.mp4?variant=2,"
        ]);
    });

    it.each([
        "[file](https://files.example/scan_(2).pdf)",
        "[file](https://files.example/clip.mp4 with spaces)",
        '[file](https://files.example/clip.mp4 "title")',
        "[file](https://files.example/clip.mp4",
        "![image](https://files.example/image.png.)",
        "![image](https://files.example/image.png)attached",
        "<https://files.example/clip.mp4!>",
        "[file](//files.example/image.png)",
        "![image](<//files.example/image.png>)",
        "[file](/\\files.example/image.png)",
        "[file](h&#x74;tps&#58;&sol;&sol;files.example/image.png)",
        "[file](https://files.example/image.png?x=1&amp;y=2)",
        "[file](\n https://files.example/image.png!)",
        "[file][asset]\n\n[asset]: //files.example/image.png",
        "[file][asset]\n\n> [asset]:\n> <https&colon;//files.example/image.png>",
        "[file][asset]\n\n[asset]: https://files.example/image.png!",
        '<a href="//files.example/image.png">file</a>',
        "<a class='asset' href=h&#116tps&#58//files.example/image.png>file</a>",
        '<a href="https://files.example/image.png?x=1&amp;y=2">file</a>',
        '<a href="https://files.example/image.png!">file</a>'
    ])("holds ambiguous URL destinations for review: %s", (content) => {
        expect(() => getMediaUrls({ content })).toThrow(/Media inspection requires a valid HTTP\(S\) URL/);
    });

    it("accepts ordinary reference destinations, raw anchor hrefs, and local links", () => {
        expect(
            getMediaUrls({
                content:
                    '[file][asset]\n\n[asset]: https://files.example/ref.png "description"\n\n' +
                    '<a title="text > caption" href="https://files.example/raw.png">file</a>\n\n' +
                    "[local](/test/thread/123) [router](/#/test) <a href='/test'>local</a>"
            })
        ).toEqual(["https://files.example/ref.png", "https://files.example/raw.png"]);
    });

    it("deduplicates the same fetched resource across surfaces while preserving meaningful query parameters", () => {
        expect(
            getMediaUrls({
                link: { url: "https://FILES.example:443/a.mp4#t=1" },
                gallery: [{ url: "https://files.example/a.mp4#t=5" }],
                content: "https://files.example/a.mp4 https://files.example/a.mp4?variant=2"
            })
        ).toEqual(["https://files.example/a.mp4", "https://files.example/a.mp4?variant=2"]);
    });

    it("returns no media only when no supported URL surface is present", () => {
        expect(getMediaUrls({})).toEqual([]);
        expect(getMediaUrls({ gallery: [] })).toEqual([]);
        expect(getMediaUrls({ content: "Plain text without links." })).toEqual([]);
    });

    it("does not skip an HTTP URL, an extensionless URL, or a page embed before loader validation", () => {
        expect(getMediaUrls({ content: "http://files.example/asset https://www.youtube.com/watch?v=123" })).toEqual([
            "http://files.example/asset",
            "https://www.youtube.com/watch?v=123"
        ]);
    });

    it("accepts 20 unique targets and repeated references, but holds a publication instead of dropping its 21st URL", () => {
        const gallery = Array.from({ length: 20 }, (_, index) => ({ url: `https://files.example/${index}.png` }));
        expect(getMediaUrls({ gallery, content: gallery[0].url })).toHaveLength(20);
        expect(() => getMediaUrls({ gallery, content: "https://files.example/extra.png" })).toThrow(/at most 20 unique URLs/);
    });

    it.each([null, {}, "https://files.example/a.png", [null], [[]], [{}], [{ url: null }], [{ url: 1 }], [{ url: "" }]])(
        "holds malformed galleries rather than silently ignoring their contents: %j",
        (gallery) => {
            expect(() => getMediaUrls({ gallery })).toThrow(/Media inspection/);
        }
    );

    it.each([
        "",
        "not a URL",
        "ftp://files.example/private.png",
        "data:image/png;base64,test",
        "https://",
        "https:files.example/private.png",
        "https://user:synthetic-secret@files.example/private.png",
        "https://files.example/with a space.png",
        "https://files.example/with\na-newline.png",
        `https://files.example/${"x".repeat(2000)}`
    ])("rejects invalid primary links without echoing the URL or credentials", (url) => {
        expect(() => getMediaUrls({ link: { url } })).toThrow("Media inspection requires a valid HTTP(S) URL.");
    });

    it("rejects an explicitly supplied link without a URL", () => {
        expect(() => getMediaUrls({ link: {} })).toThrow("Media inspection requires a valid HTTP(S) URL.");
    });

    it.each(["http://", "https://?", "https://user:synthetic-secret@files.example/a.png"])(
        "holds malformed or credentialed content URLs rather than dropping them",
        (content) => {
            expect(() => getMediaUrls({ content })).toThrow("Media inspection requires a valid HTTP(S) URL.");
        }
    );
});
