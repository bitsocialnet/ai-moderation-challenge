import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

it("passes factory settings to both router branches when pkc-js supplies only runtime hook arguments", async () => {
    const root = await mkdtemp(join(tmpdir(), "sfw-media-router-"));
    const router = join(root, "router");
    const incumbent = join(root, "challenges/@bitsocial/ai-moderation-challenge/dist");
    try {
        await mkdir(router);
        await mkdir(incumbent, { recursive: true });
        await writeFile(join(root, "package.json"), '{"type":"module"}');
        await copyFile(new URL("../deploy/sfw-media/router.mjs", import.meta.url), join(router, "router.mjs"));
        await writeFile(join(router, "google.key"), "fixture-key");
        await writeFile(join(router, "media-targets.mjs"), "export const getMediaUrls = ({link}) => link ? [link.url] : [];");
        // The installed text package can still read the legacy hook argument during a staged rollout.
        await writeFile(
            join(incumbent, "index.js"),
            `
            export default () => ({
                validateChallengeSettings({challengeSettings}) {
                    if (challengeSettings.options.model !== "text-model") throw Error("Text settings were lost");
                },
                getChallenge: ({challengeSettings}) => challengeSettings.options.model
            });
        `
        );
        // A new media bundle reads the entry supplied to the factory.
        await writeFile(
            join(router, "google.mjs"),
            `
            export default ({challengeSettings}) => ({
                validateChallengeSettings() {
                    const { apiKey, model, triageApiKey, triageModel, jevMode } = challengeSettings.options;
                    if (apiKey !== "reviewer-key" || model !== "text-model") throw Error("The reviewer was replaced");
                    if (triageApiKey !== "fixture-key" || triageModel !== "gemini-decision-1" || jevMode) throw Error("Media settings were lost");
                },
                getChallenge: () => challengeSettings.options.triageApiFormat
            });
        `
        );

        const { default: factory } = await import(pathToFileURL(join(router, "router.mjs")).href);
        const challenge = factory({
            challengeSettings: { options: { model: "text-model", apiKey: "reviewer-key", triageModel: "gpt-6-luna", jevMode: "triage" } }
        });
        expect(() => challenge.validateChallengeSettings({ challengeIndex: 0, community: {} })).not.toThrow();
        expect(await challenge.getChallenge({ challengeRequestMessage: { comment: { content: "text" } } })).toBe("text-model");
        expect(await challenge.getChallenge({ challengeRequestMessage: { comment: { link: "https://example.test/image" } } })).toBe(
            "google-decisions"
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
