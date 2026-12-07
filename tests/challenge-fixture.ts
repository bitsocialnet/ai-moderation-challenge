import type { CommunityChallengeSetting, GetChallengeArgs } from "@pkcprotocol/pkc-js/dist/node/community/types.js";
import { vi } from "vitest";
import type createChallenge from "../src/index.js";

type Log = GetChallengeArgs["log"];

// The challenge has no logger of its own: every line goes through the one pkc-js passes in. `child` returns the
// same mock so lines logged through a tagged child stay visible to assertions on the parent.
export const createLoggerMock = () => {
    const mock = Object.assign(vi.fn(), {
        error: vi.fn(),
        trace: vi.fn(),
        child: vi.fn((_options: { tags?: Record<string, string | undefined> }): unknown => mock)
    });
    return mock;
};
type LoggerMock = ReturnType<typeof createLoggerMock>;
type FixtureArgs = Omit<GetChallengeArgs, "log"> & { challengeSettings: CommunityChallengeSetting; log?: LoggerMock };

// Passed to both hooks unless a test supplies its own, so tests can assert on what would reach the pkc log buffer.
export const loggerMock = createLoggerMock();

// Existing fixtures describe one request and its settings together. Pass the settings to
// the real factory, as pkc-js does, before invoking the hook with runtime arguments.
export function withChallengeFixture(factory: typeof createChallenge) {
    return (settings: Partial<CommunityChallengeSetting>) => {
        const makeChallenge = (entry: Partial<CommunityChallengeSetting>) =>
            factory({ challengeSettings: { name: "@bitsocial/ai-moderation-challenge", ...entry } });
        return {
            ...makeChallenge(settings),
            getChallenge: ({ challengeSettings, ...args }: FixtureArgs) => {
                const { log = loggerMock, ...runtimeArgs } = args;
                return makeChallenge(challengeSettings).getChallenge({ ...runtimeArgs, log: log as unknown as Log });
            },
            validateChallengeSettings: ({ challengeSettings }: { challengeSettings: CommunityChallengeSetting }) =>
                makeChallenge(challengeSettings).validateChallengeSettings!({ log: loggerMock } as unknown as Parameters<
                    NonNullable<ReturnType<typeof factory>["validateChallengeSettings"]>
                >[0])
        };
    };
}
