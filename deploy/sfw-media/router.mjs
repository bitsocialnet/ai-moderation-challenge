// Challenge entry point for Bitsocial's SFW boards on the main node. Posts with media to inspect go to the Google
// Decisions build (google.mjs); all other posts keep the published package's text moderation. Both use the board's
// own challenge settings. Install layout: see README.md.
import { readFileSync } from "node:fs";
import googleFactory from "./google.mjs";
import { getMediaUrls } from "./media-targets.mjs";

// The daemon keeps an imported module until it restarts, and every install imports the package from the same path. The
// version in the URL makes a new install load the package that is installed now, not the copy an older install loaded.
const packageUrl = new URL("../challenges/@bitsocial/ai-moderation-challenge/", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", packageUrl), "utf8"));
const { default: incumbentFactory } = await import(new URL(`dist/index.js?v=${version}`, packageUrl).href);

// Same rules as the Google build, so a post whose links are all pages or video-site links stays on the text path.
function hasMedia(request) {
    const comment = request.comment ?? request.commentEdit;
    if (!comment) return false;
    if (comment.crosspost !== undefined) return true;
    try {
        const link = comment.link === undefined ? undefined : { url: comment.link };
        return getMediaUrls({ link, gallery: comment.gallery, content: comment.content }).length > 0;
    } catch {
        // The Google build holds what it cannot inspect and gives the reason.
        return true;
    }
}

// Google checks media first and may post it. Only the board's own reviewer can hold a post, so its settings stay as they are.
function googleSettings(settings) {
    const options = { ...settings.options };
    for (const key of Object.keys(options)) {
        if (/^(jev|triage)/.test(key)) delete options[key];
    }
    Object.assign(options, {
        inspectMedia: "true",
        googleMaxReviewProbability: "0.10",
        triageApiUrl: "https://generativelanguage.googleapis.com/v1beta/decisions",
        triageModel: "gemini-decision-1",
        triageApiFormat: "google-decisions",
        triageApiKey: readFileSync(new URL("./google.key", import.meta.url), "utf8").trim()
    });
    return { ...settings, options };
}

export default function factory(args) {
    const text = incumbentFactory(args);
    const textSettings = args.challengeSettings;
    const makeMedia = () => {
        const challengeSettings = googleSettings(textSettings);
        return { challengeSettings, file: googleFactory({ ...args, challengeSettings }) };
    };

    // Pass the entry to both factories and to the hooks of packages still on the older contract.
    return {
        ...text,
        validateChallengeSettings(input) {
            text.validateChallengeSettings?.({ ...input, challengeSettings: textSettings });
            const { file, challengeSettings } = makeMedia();
            file.validateChallengeSettings({ ...input, challengeSettings });
        },
        getChallenge(input) {
            if (!hasMedia(input.challengeRequestMessage)) return text.getChallenge({ ...input, challengeSettings: textSettings });
            const { file, challengeSettings } = makeMedia();
            return file.getChallenge({ ...input, challengeSettings });
        }
    };
}
