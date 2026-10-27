import { mutators } from '@/src/zero/mutators';
import { currentChatDb } from '../local/chatDb';
import type { ChatDb } from '../local/db/open';
import { mutateLocalFirst } from '../local/mutations/localFirst';
import { reactionPlan } from '../local/mutations/plans';

type ReactMutator = ReturnType<typeof mutators.messages.react>;

type MutateZero = {
  mutate: (payload: ReactMutator) => unknown;
  /** The signed-in user, as Zero knows it. */
  userID?: string | undefined;
};

/**
 * Same mutate as the actions sheet / reactions host, applied to the stored rows first.
 * `channelId` only speeds the lookup of the stored message up.
 */
export const toggleReaction = (
  zero: MutateZero,
  input: {
    messageId: string;
    emojiName: string;
    hasReacted: boolean;
    createId: () => string;
    now?: number;
    channelId?: string;
    db?: ChatDb | null;
  },
): void => {
  const timestamp = input.now ?? Date.now();
  const action = input.hasReacted ? 'remove' : 'add';
  const plan = zero.userID
    ? reactionPlan({
        channelId: input.channelId,
        messageId: input.messageId,
        emoji: input.emojiName,
        userId: zero.userID,
        action,
      })
    : null;
  mutateLocalFirst(
    input.db === undefined ? currentChatDb() : input.db,
    plan,
    () =>
      zero.mutate(
        mutators.messages.react({
          messageId: input.messageId,
          emojiName: input.emojiName,
          action,
          timestamp,
          reactionId: input.hasReacted ? undefined : input.createId(),
          countId: input.hasReacted ? undefined : input.createId(),
        }),
      ),
    { onFail: (): void => undefined },
  );
};
