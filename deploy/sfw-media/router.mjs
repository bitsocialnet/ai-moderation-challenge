// Challenge entry point for Bitsocial's SFW boards on the main node. Posts with media to inspect go to the Google
// Decisions build (google.mjs); all other posts keep the published package's text moderation. Both use the board's
// own challenge settings. Install layout: see README.md.
import { readFileSync } from "node:fs";
import incumbentFactory from "../challenges/@bitsocial/ai-moderation-challenge/dist/index.js";
import googleFactory from "./google.mjs";
import { getMediaUrls } from "./media-targets.mjs";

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

function googleSettings(settings) {
    const options = { ...settings.options };
    for (const key of Object.keys(options)) {
        if (/^(jev|triage)/.test(key) || ["fallbackModel", "reasoningEffort"].includes(key)) delete options[key];
    }
    Object.assign(options, {
        apiUrl: "https://generativelanguage.googleapis.com/v1beta/decisions",
        model: "gemini-decision-1",
        apiFormat: "google-decisions",
        inspectMedia: "true",
        googleMaxReviewProbability: "0.10",
        lunaStillImageReview: "true",
        triageApiKey: settings.options.triageApiKey,
        triageApiUrl: settings.options.triageApiUrl,
        triageApiFormat: settings.options.triageApiFormat,
        triageModel: settings.options.triageModel,
        triageReasoningEffort: settings.options.triageReasoningEffort,
        apiKey: readFileSync(new URL("./google.key", import.meta.url), "utf8").trim()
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
