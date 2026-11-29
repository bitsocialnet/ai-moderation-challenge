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

const invalidMediaUrl = () => new Error("Media inspection requires a valid HTTP(S) URL.");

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
    let url = raw;
    while (url) {
        const withoutPunctuation = url.replace(/[.,;:!?"']+$/, "");
        if (withoutPunctuation !== url) {
            url = withoutPunctuation;
            continue;
        }
        // 5chan's bare URL parser strips unmatched trailing closing parentheses.
        if (url.endsWith(")") && (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)) {
            url = url.slice(0, -1);
            continue;
        }
        break;
    }
    return url;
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

function* getContentUrls(content: string): Iterable<string> {
    checkSecondaryDestinations(content);
    const links = new RegExp(CONTENT_LINK_PATTERN);
    const destinations = new RegExp(MARKDOWN_DESTINATION_PATTERN);
    let match: RegExpExecArray | null;

    while ((match = links.exec(content)) !== null) {
        const [, imageMarker, label, unsupportedLink, autolink, bare] = match;
        if (bare !== undefined) {
            yield trimContentUrl(bare);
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

        for (const labelUrl of label.matchAll(BARE_URL_PATTERN)) yield trimContentUrl(labelUrl[0]);
        yield url;
        links.lastIndex = destinations.lastIndex;
    }
}

/**
 * Inspect the primary link, every gallery URL, and all HTTP(S) URLs in content,
 * including replies and edits. Author-supplied tags/extensions cannot exempt a
 * URL. This intentionally includes page links: the loader must hold unsupported
 * pages/embeds for review instead of crawling them or treating them as safe.
 * Network access and destination/MIME validation belong to the media loader.
 */
export const getMediaUrls = ({ link, gallery, content }: MediaTarget): string[] => {
    const urls = new Set<string>();
    const add = (value: unknown) => {
        urls.add(normalizeMediaUrl(value));
        if (urls.size > MAX_MEDIA_URLS) throw new Error("Media inspection supports at most 20 unique URLs per publication.");
    };

    if (link !== undefined) add(link?.url);
    if (gallery !== undefined) {
        if (!Array.isArray(gallery)) throw new Error("Media inspection requires a valid gallery.");
        for (const item of gallery) {
            if (typeof item !== "object" || item === null || Array.isArray(item) || !("url" in item)) {
                throw new Error("Media inspection requires valid gallery items.");
            }
            add(item.url);
        }
    }
    if (content !== undefined) {
        if (typeof content !== "string") throw new Error("Media inspection requires valid publication content.");
        for (const url of getContentUrls(content)) add(url);
    }
    return [...urls];
};
