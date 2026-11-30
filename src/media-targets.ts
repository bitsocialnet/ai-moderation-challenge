const MAX_MEDIA_URLS = 20;
const MAX_MEDIA_URL_LENGTH = 2000;
const BARE_URL_PATTERN = /https?:\/\/[^\s<>[\]]*/gi;
const BARE_URL_AT_START = /^https?:\/\/[^\s<>[\]]*/i;
const CHARACTER_REFERENCE_PATTERN = /&(?:#(?:\d|x[\da-f])|[a-z][a-z\d]{0,31};)/i;
const URL_LIKE_PREFIX = /https?:|[/\\]{2}/.source + "|[^\\s()<>]*" + CHARACTER_REFERENCE_PATTERN.source;
const URL_LIKE_DESTINATION_PATTERN = new RegExp("^(?:" + URL_LIKE_PREFIX + ")", "i");
const MARKDOWN_LINK_START = /(?:(!?)\[([^\n[\]]*)\]|(\]))\(\s*/;
const CONTENT_LINK_PATTERN = new RegExp(
    MARKDOWN_LINK_START.source +
        "(?=<?(?:" +
        URL_LIKE_PREFIX +
        "))|" +
        /<(https?:\/\/[^\s<>]*)>/.source +
        "|(" +
        BARE_URL_PATTERN.source +
        ")",
    "gi"
);
const MARKDOWN_DESTINATION_PATTERN = /(?:<(https?:\/\/[^\n<>]*)>|(https?:\/\/[^\n)]*))\s*\)/iy;
const MARKDOWN_REFERENCE_PATTERN = /(?:^|[\s>])\[[^\n[\]]+\]:[\t\r\n >]*(?:<([^>\n]*)>|([^\s<>]+))/gi;
const HTML_ANCHOR_PATTERN = /<a(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
const HTML_ATTRIBUTE_PATTERN = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/gi;
const HTML_LEGACY_REFERENCE_PATTERN = /&[a-z][a-z\d]*(?=$|[^a-z\d=])/i;

type MediaTarget = {
    link?: { url?: string };
    gallery?: unknown;
    content?: string;
};

/** A publication shows something the loader cannot inspect; `detail` is safe to show moderators. */
export class UninspectableMediaError extends Error {
    constructor(
        message: string,
        readonly detail: string
    ) {
        super(message);
        this.name = "UninspectableMediaError";
    }
}

const invalidMediaUrl = () =>
    new UninspectableMediaError("Media inspection requires a valid HTTP(S) URL.", "a link in the post could not be read safely");

// Which URLs a client renders as media, kept in sync by hand with:
// - 5chan src/lib/utils/media-utils.ts (getLinkMediaInfo, getDirectMediaExtension) and embed-utils.ts (canEmbed);
// - Seedit src/lib/utils/media-utils.ts (getLinkMediaInfo), src/data/media-extensions.ts and embed-utils.ts;
// - pkc-js src/runtime/node/util.ts (_getThumbnailUrlOfLink), which makes an image-suffixed link its own thumbnail.
// 5chan is the only client that turns links in post text into media (embed button and hover preview); Seedit shows
// them as plain links. An attached link is rendered by every client, so it is media if any of them treats it as one.
const FIVECHAN_MEDIA_EXTENSIONS = new Set(
    "jpg jpeg jpe jfif jif png apng gif webp avif svg bmp ico tiff mp4 webm mov avi mkv flv wmv m4v mp3 wav ogg flac aac m4a wma swf".split(
        " "
    )
);
const SEEDIT_MEDIA_EXTENSIONS = new Set(
    (
        "3ds apng avci avcs avif azv b16 bmp btf btif cgm cmx dds dib djv djvu dng dpx drle dwg dxf emf exr fbs fh fh4 fh5 fh7 fhc fits " +
        "fpx fst g3 gif heic heics heif heifs hej2 ico ief jaii jais jfif jhc jls jng jp2 jpe jpeg jpf jpg jpg2 jph jpx jxl jxr jxra jxrs " +
        "jxs jxsc jxsi jxss ktx ktx2 mdi mmr npx pbm pct pcx pgm pic png pnm ppm psd pti ras rgb rlc sgi sid svg svgz t38 tap tfx tga tif " +
        "tiff uvg uvi uvvg uvvi vtf wbmp wdp webp wmf xbm xif xpm xwd " +
        "3g2 3gp 3gpp asf asx avi dvb f4v fli flv fvt h261 h263 h264 jpgm jpgv jpm m1v m2t m2ts m2v m4s m4u m4v mj2 mjp2 mk3d mks mkv mng " +
        "mov movie mp4 mp4v mpe mpeg mpg mpg4 mts mxu ogv pyv qt smv ts uvh uvm uvp uvs uvu uvv uvvh uvvm uvvp uvvs uvvu uvvv viv vob " +
        "webm wm wmv wmx wvx " +
        "aac adp adts aif aifc aiff amr au caf dra dts dtshd ecelp4800 ecelp7470 ecelp9600 eol flac kar lvp m2a m3a m3u m4a m4b mid midi " +
        "mka mp2 mp2a mp3 mp4a mpga mxmf oga ogg opus pya ra ram rip rmi rmp s3m sil snd spx uva uvva wav wax weba wma xm pdf"
    ).split(" ")
);
const PKC_THUMBNAIL_SUFFIXES = [".jpg", ".jpeg", ".png", ".gif", ".webp"];
const hosts = (...names: string[]) => new Set(names);
const YOUTUBE_HOSTS = hosts(
    "youtube.com",
    "www.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "m.youtube.com",
    "music.youtube.com",
    "yewtu.be",
    "inv.nadeko.net",
    "yt.artemislena.eu",
    "invidious.nerdvpn.de"
);
const X_HOSTS = hosts("twitter.com", "www.twitter.com", "x.com", "www.x.com");
const REDDIT_HOSTS = hosts("reddit.com", "www.reddit.com", "old.reddit.com");
const VIMEO_HOSTS = hosts("vimeo.com", "www.vimeo.com", "player.vimeo.com");
const EMBED_HOSTS = hosts(
    ...YOUTUBE_HOSTS,
    ...X_HOSTS,
    ...REDDIT_HOSTS,
    ...VIMEO_HOSTS,
    "twitch.tv",
    "www.twitch.tv",
    "tiktok.com",
    "www.tiktok.com",
    "instagram.com",
    "www.instagram.com",
    "odysee.com",
    "www.odysee.com",
    "bitchute.com",
    "www.bitchute.com",
    "soundcloud.com",
    "www.soundcloud.com",
    "on.soundcloud.com",
    "api.soundcloud.com",
    "w.soundcloud.com",
    "streamable.com",
    "www.streamable.com",
    "spotify.com",
    "www.spotify.com",
    "open.spotify.com"
);

const isNextImage = (url: URL) => url.pathname === "/_next/image" && url.search.startsWith("?url=");

const getFivechanExtension = (url: URL) => {
    const format = url.searchParams.get("format")?.toLowerCase() ?? "";
    if (FIVECHAN_MEDIA_EXTENSIONS.has(format)) return format;
    const parts = url.pathname.toLowerCase().split(".");
    return parts.length > 1 ? parts[parts.length - 1] : "";
};

const getSeeditExtension = (url: URL) => {
    const fileName = url.pathname.toLowerCase().slice(url.pathname.lastIndexOf("/") + 1);
    const dot = fileName.lastIndexOf(".");
    return dot === -1 ? "" : fileName.slice(dot + 1);
};

const pathParts = (url: URL) => url.pathname.split("/").filter(Boolean);

const hasXStatusId = (url: URL) => {
    const parts = pathParts(url);
    const index = parts.findIndex((part) => part === "status" || part === "statuses");
    return index !== -1 && /^\d+$/.test(parts[index + 1] ?? "");
};

const hasVimeoVideoId = (url: URL) => {
    const parts = pathParts(url);
    const keyword = Math.max(parts.lastIndexOf("video"), parts.lastIndexOf("videos"));
    const idIndex = keyword >= 0 ? keyword + 1 : parts[0] === "channels" ? 2 : 0;
    return /^\d+$/.test(parts[idIndex] ?? "");
};

// 5chan's canEmbed. 5chan also plays any yt.* host, but an unlisted yt.* host is the author's own site,
// whose preview image and files nobody moderates, so it is treated like any other host.
const isFivechanEmbed = (url: URL) => {
    if (X_HOSTS.has(url.host)) return hasXStatusId(url);
    if (REDDIT_HOSTS.has(url.host)) return url.pathname.includes("/comments/");
    if (VIMEO_HOSTS.has(url.host)) return hasVimeoVideoId(url);
    return EMBED_HOSTS.has(url.host);
};

// Links in post text: only 5chan renders them as media, and its embed check wins over the file extension.
// Embedded players and their thumbnails load from the video site itself, which moderates its own uploads.
const getContentMediaUrl = (href: string): string | undefined => {
    const url = new URL(href);
    if (isNextImage(url)) return href;
    // 5chan web previews ibb.co pages with this derived thumbnail.
    if (url.host === "ibb.co") return `https://i.ibb.co/${url.pathname.split("/")[1] ?? ""}/thumbnail.jpg`;
    if (isFivechanEmbed(url)) return undefined;
    return FIVECHAN_MEDIA_EXTENSIONS.has(getFivechanExtension(url)) ? href : undefined;
};

// An attached link to a video or social site shows that site's own player or preview image.
const isEmbedSite = (url: URL) => EMBED_HOSTS.has(url.host);

// Seedit's canEmbed, which has no Vimeo player.
const isSeeditEmbed = (url: URL) =>
    REDDIT_HOSTS.has(url.host) ? url.pathname.includes("/comments/") : !VIMEO_HOSTS.has(url.host) && EMBED_HOSTS.has(url.host);

const isSeeditMedia = (url: URL) => {
    const extension = getSeeditExtension(url);
    // Seedit's embed check wins over every file type except PDF.
    return SEEDIT_MEDIA_EXTENSIONS.has(extension) && (extension === "pdf" || !isSeeditEmbed(url));
};

// The attached link: media if any client or the community's thumbnail fetch shows it as one. Each client's
// embed check wins over its own file hints. pkc-js tests the suffix of the link as published, fragment included.
const isAttachedMedia = (url: URL, published: string) =>
    isNextImage(url) ||
    (!isFivechanEmbed(url) && FIVECHAN_MEDIA_EXTENSIONS.has(getFivechanExtension(url))) ||
    isSeeditMedia(url) ||
    PKC_THUMBNAIL_SUFFIXES.some((suffix) => published.toLowerCase().endsWith(suffix));

const normalizeMediaUrl = (value: unknown): string => {
    if (typeof value !== "string") throw invalidMediaUrl();
    const candidate = value.trim();
    if (!/^https?:\/\//i.test(candidate) || candidate.length > MAX_MEDIA_URL_LENGTH || /[\s\u0000-\u001f\u007f]/.test(candidate)) {
        throw invalidMediaUrl();
    }
    let url: URL;
    try {
        url = new URL(candidate);
    } catch {
        throw invalidMediaUrl();
    }
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) throw invalidMediaUrl();
    // A fragment changes presentation, not the bytes the loader must inspect.
    url.hash = "";
    if (url.href.length > MAX_MEDIA_URL_LENGTH) throw invalidMediaUrl();
    return url.href;
};

const trimContentUrl = (raw: string): string => {
    // Trimming punctuation never changes the parenthesis counts, so each kind is counted once.
    const opening = raw.split("(").length - 1;
    let closing = raw.split(")").length - 1;
    let end = raw.length;
    while (end > 0) {
        const last = raw[end - 1]!;
        if (`.,;:!?"'`.includes(last)) {
            end--;
            continue;
        }
        // 5chan's bare URL parser strips unmatched trailing closing parentheses.
        if (last === ")" && closing > opening) {
            end--;
            closing--;
            continue;
        }
        break;
    }
    return raw.slice(0, end);
};

const requireMatchingBareUrl = (source: string, start: number, destination: string) => {
    const bareUrl = source.slice(start).match(BARE_URL_AT_START)?.[0];
    if (bareUrl === undefined || normalizeMediaUrl(trimContentUrl(bareUrl)) !== normalizeMediaUrl(destination)) {
        throw invalidMediaUrl();
    }
};

const checkSecondaryDestination = (content: string, start: number, raw: string, html: boolean) => {
    const destination = raw.trim();
    const compactDestination = destination.replace(/[\t\r\n]/g, "");
    if (!URL_LIKE_DESTINATION_PATTERN.test(compactDestination)) return;
    // Seedit interprets reference destinations and raw HTML hrefs. 5chan
    // finds bare URLs in the same source, so a disagreement requires review.
    if (
        destination !== compactDestination ||
        /[\\<>]/.test(destination) ||
        CHARACTER_REFERENCE_PATTERN.test(destination) ||
        (html && HTML_LEGACY_REFERENCE_PATTERN.test(destination))
    ) {
        throw invalidMediaUrl();
    }
    requireMatchingBareUrl(content, start + raw.length - raw.trimStart().length, destination);
};

const checkSecondaryDestinations = (content: string) => {
    for (const reference of content.matchAll(MARKDOWN_REFERENCE_PATTERN)) {
        const raw = reference[1] ?? reference[2];
        if (raw) checkSecondaryDestination(content, reference.index + reference[0].lastIndexOf(raw), raw, false);
    }
    for (const anchor of content.matchAll(HTML_ANCHOR_PATTERN)) {
        for (const attribute of anchor[0].matchAll(HTML_ATTRIBUTE_PATTERN)) {
            if (attribute[1].toLowerCase() !== "href") continue;
            const raw = attribute[2] ?? attribute[3] ?? attribute[4];
            if (raw) checkSecondaryDestination(content, anchor.index + attribute.index + attribute[0].lastIndexOf(raw), raw, true);
            break;
        }
    }
};

// A bare URL no client can parse, such as a lone "https://", is never rendered as media.
const getBareContentUrl = (raw: string) => {
    const url = trimContentUrl(raw);
    return URL.canParse(url) ? url : undefined;
};

function* getContentUrls(content: string): Iterable<string> {
    checkSecondaryDestinations(content);
    const links = new RegExp(CONTENT_LINK_PATTERN);
    const destinations = new RegExp(MARKDOWN_DESTINATION_PATTERN);
    let match: RegExpExecArray | null;

    while ((match = links.exec(content)) !== null) {
        const [, imageMarker, label, unsupportedLink, autolink, bare] = match;
        if (bare !== undefined) {
            const url = getBareContentUrl(bare);
            if (url !== undefined) yield url;
            continue;
        }
        // A URL after a closing label can be nested or malformed Markdown.
        if (unsupportedLink !== undefined) throw invalidMediaUrl();
        if (autolink !== undefined) {
            requireMatchingBareUrl(content, match.index + 1, autolink);
            yield autolink;
            continue;
        }

        const start = links.lastIndex;
        destinations.lastIndex = start;
        const destination = destinations.exec(content);
        if (!destination) throw invalidMediaUrl();
        const [, angleUrl, plainUrl] = destination;
        const url = (angleUrl ?? plainUrl).trim();
        // 5chan keeps punctuation in an explicit href and closes at the first
        // right parenthesis. Other Markdown renderers can balance parentheses
        // or interpret escapes, so hold ambiguous destinations for review.
        if (/[\\<>]/.test(url) || CHARACTER_REFERENCE_PATTERN.test(url) || (plainUrl !== undefined && url.includes("("))) {
            throw invalidMediaUrl();
        }
        // 5chan tokenizes image syntax, empty labels, and multi-line links as bare URLs.
        if (imageMarker || !label || match[0].includes("\n") || destination[0].includes("\n")) {
            requireMatchingBareUrl(content, start + (angleUrl === undefined ? 0 : 1), url);
        }

        for (const labelUrl of label.matchAll(BARE_URL_PATTERN)) {
            const bareUrl = getBareContentUrl(labelUrl[0]);
            if (bareUrl !== undefined) yield bareUrl;
        }
        yield url;
        links.lastIndex = destinations.lastIndex;
    }
}

/**
 * Return the URLs that clients render as media: every gallery file, the attached
 * link when a client shows it as a file, and links in content that 5chan embeds
 * as files, including replies and edits. Author-supplied tags cannot change
 * this; client rendering rules decide it. Links to video or social sites and
 * links to ordinary pages in content are moderated as text. An attached link to
 * any other page throws: clients show that page's preview image, which this
 * challenge does not crawl. Network access and MIME validation belong to the
 * media loader.
 */
export const getMediaUrls = ({ link, gallery, content }: MediaTarget): string[] => {
    const urls = new Set<string>();
    const add = (value: unknown) => {
        urls.add(normalizeMediaUrl(value));
        if (urls.size > MAX_MEDIA_URLS) {
            throw new UninspectableMediaError(
                "Media inspection supports at most 20 unique URLs per publication.",
                "the post links more than 20 media files"
            );
        }
    };

    if (link !== undefined) {
        const url = new URL(normalizeMediaUrl(link?.url));
        if (isAttachedMedia(url, String(link?.url).trim())) add(url.href);
        else if (!isEmbedSite(url)) {
            throw new UninspectableMediaError(
                "Media inspection does not crawl attached web pages for their preview image.",
                `the attached link to ${url.host} is a web page, and its preview image can't be checked`
            );
        }
    }
    if (gallery !== undefined) {
        const malformed = () =>
            new UninspectableMediaError("Media inspection requires a valid gallery.", "the post's gallery is malformed");
        if (!Array.isArray(gallery)) throw malformed();
        for (const item of gallery) {
            if (typeof item !== "object" || item === null || Array.isArray(item) || !("url" in item)) throw malformed();
            add(item.url);
        }
    }
    if (content !== undefined) {
        if (typeof content !== "string") {
            throw new UninspectableMediaError("Media inspection requires valid publication content.", "the post content is malformed");
        }
        for (const url of getContentUrls(content)) {
            const media = getContentMediaUrl(normalizeMediaUrl(url));
            if (media !== undefined) add(media);
        }
    }
    return [...urls];
};
