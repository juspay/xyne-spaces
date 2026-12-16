import { mutators } from '@/src/zero/mutators';
import { currentChatDb } from '../local/chatDb';
import type { ChatDb } from '../local/db/open';
import { mutateLocalFirst } from '../local/mutations/localFirst';
import { enqueueOp } from '../local/ops/enqueue';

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
    /** The server rejected the reaction, after the stored rows were put back. */
    onFail?: () => void;
  },
): void => {
  const timestamp = input.now ?? Date.now();
  const action = input.hasReacted ? 'remove' : 'add';
  const db = input.db === undefined ? currentChatDb() : input.db;
  const userId = zero.userID;
  const reactionId = input.hasReacted ? undefined : input.createId();
  const countId = input.hasReacted ? undefined : input.createId();
  const onFail = input.onFail ?? ((): void => undefined);
  // The end state is queued, never a toggle, so a resend after a restart cannot undo itself.
  if (db && userId) {
    enqueueOp(
      db,
      {
        kind: 'react',
        messageId: input.messageId,
        emojiName: input.emojiName,
        action,
        userId,
        timestamp,
        ...(input.channelId !== undefined && { channelId: input.channelId }),
        ...(reactionId !== undefined && { reactionId }),
        ...(countId !== undefined && { countId }),
      },
      { onFail },
    );
    return;
  }
  mutateLocalFirst(
    null,
    null,
    () =>
      zero.mutate(
        mutators.messages.react({
          messageId: input.messageId,
          emojiName: input.emojiName,
          action,
          timestamp,
          reactionId,
          countId,
        }),
      ),
    { onFail },
  );
};
