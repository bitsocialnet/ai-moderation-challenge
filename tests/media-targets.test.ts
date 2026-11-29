import { describe, expect, it } from "vitest";
import { getMediaUrls, UninspectableMediaError } from "../src/media-targets.js";

describe("publication media targets", () => {
    it("collects the attached file, every gallery file regardless of author tags, and file links in content", () => {
        expect(
            getMediaUrls({
                link: { url: "https://files.example/download.jpg?id=1" },
                gallery: [
                    { url: "https://files.example/second", htmlTagName: "a" },
                    { url: "https://files.example/third.mp4", htmlTagName: "img" },
                    { url: "https://files.example/fourth.mp3" }
                ],
                content: "https://video.example/watch?v=5 and https://files.example/scan.pdf and https://files.example/clip.webm"
            })
        ).toEqual([
            "https://files.example/download.jpg?id=1",
            "https://files.example/second",
            "https://files.example/third.mp4",
            "https://files.example/fourth.mp3",
            "https://files.example/clip.webm"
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
            "https://files.example/d.wav"
        ]);
    });

    it("trims sentence punctuation and surrounding parentheses without removing balanced filename parentheses", () => {
        expect(
            getMediaUrls({
                content: 'See (https://files.example/a.png), (https://files.example/scan_(2).png). "https://files.example/b.mp4"!'
            })
        ).toEqual(["https://files.example/a.png", "https://files.example/scan_(2).png", "https://files.example/b.mp4"]);
    });

    it("preserves path and query punctuation in explicit Markdown destinations", () => {
        expect(
            getMediaUrls({
                content:
                    "[https://files.example/label.jpg]( https://files.example/asset.png?v=1. ) " +
                    "[file](https://files.example/scan_%282%29.png?variant[0]=2!) " +
                    "[file](<https://files.example/clip.mp4?variant=2,>)"
            })
        ).toEqual([
            "https://files.example/label.jpg",
            "https://files.example/asset.png?v=1.",
            "https://files.example/scan_%282%29.png?variant[0]=2!",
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

    it("inspects files on an unlisted yt.* host, which no video site moderates", () => {
        expect(getMediaUrls({ content: "https://yt.example.org/watch?v=1 https://yt.example.org/x.jpg" })).toEqual([
            "https://yt.example.org/x.jpg"
        ]);
    });

    it("derives the ibb.co thumbnail from the same path segment as 5chan", () => {
        expect(getMediaUrls({ content: "https://ibb.co//AbC123" })).toEqual(["https://i.ibb.co//thumbnail.jpg"]);
    });

    it("trims a long run of closing parentheses in one pass", () => {
        expect(getMediaUrls({ content: "https://files.example/a.png" + ")".repeat(40_000) })).toEqual(["https://files.example/a.png"]);
    });

    it("returns no media only when no supported URL surface is present", () => {
        expect(getMediaUrls({})).toEqual([]);
        expect(getMediaUrls({ gallery: [] })).toEqual([]);
        expect(getMediaUrls({ content: "Plain text without links." })).toEqual([]);
    });

    it("moderates page and video-site links in content as text, as 5chan shows them as links or players", () => {
        expect(
            getMediaUrls({
                content:
                    "http://files.example/asset https://www.youtube.com/watch?v=123 https://m.youtube.com/watch?v=1&ra=m " +
                    "https://www.bitchute.com/video/pZTx0THcjsRT https://github.com/org/repo/blob/main/src/index.ts " +
                    "https://files.example/scan.pdf https://www.youtube.com/clip.mp4 https://x.com/user/status/1/photo.jpg"
            })
        ).toEqual([]);
    });

    it("follows 5chan for files in content: format queries, Next.js images, ibb.co previews and non-embed X paths", () => {
        expect(
            getMediaUrls({
                content:
                    "https://pbs.twimg.com/media/abc?format=jpg&name=small https://site.example/_next/image?url=%2Fa.png&w=64 " +
                    "https://ibb.co/AbC123 https://x.com/media/a.jpg"
            })
        ).toEqual([
            "https://pbs.twimg.com/media/abc?format=jpg&name=small",
            "https://site.example/_next/image?url=%2Fa.png&w=64",
            "https://i.ibb.co/AbC123/thumbnail.jpg",
            "https://x.com/media/a.jpg"
        ]);
    });

    it.each([
        ["https://files.example/a.PNG", "https://files.example/a.PNG"],
        ["https://files.example/a?format=webp", "https://files.example/a?format=webp"],
        ["https://files.example/scan.pdf", "https://files.example/scan.pdf"],
        ["https://files.example/photo.heic", "https://files.example/photo.heic"],
        ["https://files.example/page?x=.jpg", "https://files.example/page?x=.jpg"],
        ["https://files.example/page#.jpg", "https://files.example/page"],
        ["https://www.youtube.com/thumb.jpg", "https://www.youtube.com/thumb.jpg"],
        ["https://yt.example.org/clip.mp4", "https://yt.example.org/clip.mp4"]
    ])("inspects an attached link that a client or the community thumbnail fetch shows as a file: %s", (url, inspected) => {
        expect(getMediaUrls({ link: { url } })).toEqual([inspected]);
    });

    it.each([
        "https://www.youtube.com/watch?v=1",
        "https://youtu.be/abc",
        "https://www.bitchute.com/video/pZTx0THcjsRT/",
        "https://www.reddit.com/r/pics/",
        "https://x.com/user",
        "https://www.youtube.com/watch?v=1&format=mp4"
    ])("moderates an attached video or social site link as text: %s", (url) => {
        expect(getMediaUrls({ link: { url } })).toEqual([]);
    });

    it.each(["https://news.example/article", "https://files.example/download?id=1", "https://yt.example.org/watch?v=1"])(
        "holds an attached web page, whose preview image clients show but the challenge does not crawl: %s",
        (url) => {
            expect(() => getMediaUrls({ link: { url } })).toThrow(UninspectableMediaError);
            expect(() => getMediaUrls({ link: { url } })).toThrow(
                expect.objectContaining({ detail: expect.stringContaining(new URL(url).host) })
            );
        }
    );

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

    it.each(["make sure the site uses https:// not http://", "https://? and https://."])(
        "moderates a bare scheme that no client can parse as text: %s",
        (content) => {
            expect(getMediaUrls({ content })).toEqual([]);
        }
    );

    it("holds credentialed content URLs rather than dropping them", () => {
        expect(() => getMediaUrls({ content: "https://user:synthetic-secret@files.example/a.png" })).toThrow(
            "Media inspection requires a valid HTTP(S) URL."
        );
    });
});
