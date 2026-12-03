import type { CommunityChallengeSetting, GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import type createChallenge from "../src/index.js";

type FixtureArgs = GetChallengeArgs & { challengeSettings: CommunityChallengeSetting };

// Existing fixtures describe one request and its settings together. Pass the settings to
// the real factory, as pkc-js does, before invoking the hook with runtime arguments.
export function withChallengeFixture(factory: typeof createChallenge) {
    return (settings: Partial<CommunityChallengeSetting>) => {
        const makeChallenge = (entry: Partial<CommunityChallengeSetting>) =>
            factory({ challengeSettings: { name: "@bitsocial/ai-moderation-challenge", ...entry } });
        return {
            ...makeChallenge(settings),
            getChallenge: ({ challengeSettings, ...args }: FixtureArgs) => makeChallenge(challengeSettings).getChallenge(args),
            validateChallengeSettings: ({ challengeSettings }: { challengeSettings: CommunityChallengeSetting }) =>
                makeChallenge(challengeSettings).validateChallengeSettings!(
                    {} as Parameters<NonNullable<ReturnType<typeof factory>["validateChallengeSettings"]>>[0]
                )
        };
    };
}
