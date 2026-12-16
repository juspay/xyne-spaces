import type { Zero } from '@rocicorp/zero';
import { BookmarkEntityType } from '@xyne/shared';

import { mutators } from '@/src/zero/mutators';
import { currentChatDb } from '../local/chatDb';
import { journalOp } from '../local/ops/enqueue';
import { upsertReminderMetadataWithContext, type ReminderMetadataContext } from '../model/reminder';

export type ExistingReminderBookmark = {
  isDeleted?: boolean;
  isCompleted?: boolean;
  metadata: unknown;
} | null;

export type OnReminderDeps = {
  zero: Zero;
  createId: () => string;
  now: () => number;
};

export const applyReminder = (
  deps: OnReminderDeps,
  args: {
    messageId: string;
    remindAtMs: number;
    existing: ExistingReminderBookmark;
    context: ReminderMetadataContext;
  },
): 'update' | 'add' => {
  const metadata = upsertReminderMetadataWithContext(
    args.existing?.metadata,
    args.remindAtMs,
    args.context,
  );
  const active =
    args.existing !== null &&
    args.existing.isDeleted !== true &&
    args.existing.isCompleted !== true;
  const { messageId } = args;
  const timestamp = deps.now();
  if (active) {
    void journalOp(
      currentChatDb(),
      { kind: 'bookmark', messageId, mode: 'update', timestamp, metadata },
      deps.zero.mutate(
        mutators.bookmark.updateMetadata({
          entityId: messageId,
          entityType: BookmarkEntityType.MESSAGE,
          metadata,
          timestamp,
        }),
      ),
    );
    return 'update';
  }
  const bookmarkId = deps.createId();
  void journalOp(
    currentChatDb(),
    { kind: 'bookmark', messageId, mode: 'add', bookmarkId, timestamp, metadata },
    deps.zero.mutate(
      mutators.bookmark.add({
        entityId: messageId,
        entityType: BookmarkEntityType.MESSAGE,
        bookmarkId,
        timestamp,
        metadata,
      }),
    ),
  );
  return 'add';
};
