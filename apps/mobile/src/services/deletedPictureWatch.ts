import type { Zero } from '@rocicorp/zero';
import { AttachmentEntityType } from '@xyne/shared';

import { forgetAttachmentFiles } from '@/src/features/chat/v2/media/mediaPreviewCache';
import { queryCacheActor, type QueryCacheContext } from '@/src/machines/queryCacheMachine';
import { getAuthSessionGeneration } from '@/src/services/authSessionLifecycle';
import { queries } from '@/src/zero/queries';

/** The attachments of a saved chat that are not deleted, each with its message. */
function listAttachments(
  chat:
    | QueryCacheContext['channelConversations'][string]
    | QueryCacheContext['threadConversations'][string],
): Map<string, string> {
  // A row saved by the notification extension can come without its attachments.
  const attachments =
    'messages' in chat
      ? chat.messages.flatMap(message => message.attachments ?? [])
      : chat.flatMap(conversation => conversation.initialMessageAttachments ?? []);
  return new Map(
    attachments
      .filter(({ entityType, isDeleted }) => entityType === AttachmentEntityType.CHAT && !isDeleted)
      .map(({ id, entityId }) => [id, entityId]),
  );
}

/**
 * Deletes the saved files of attachments that left a saved chat, by message, if the server no
 * longer has them. They can also leave it because the list moved, was cut short or is loading.
 * Offline there is no answer; it waits.
 */
async function forgetDeletedAttachments(zero: Zero, gone: Map<string, string[]>): Promise<void> {
  const generation = getAuthSessionGeneration();
  // One after another, since a list that moved can lose many at once.
  for (const [initialMessageId, ids] of gone) {
    const rows = await zero.run(queries.attachmentsByInitialMessage({ initialMessageId }), {
      type: 'complete',
    });
    if (getAuthSessionGeneration() !== generation) return;
    const kept = new Set(rows.filter(({ isDeleted }) => !isDeleted).map(({ id }) => id));
    ids.filter(id => !kept.has(id)).forEach(forgetAttachmentFiles);
  }
}

/** Deletes the saved files of messages and attachments that are deleted from a saved chat. */
export function watchDeletedPictures(zero: Zero): () => void {
  let last = queryCacheActor.getSnapshot().context;
  const subscription = queryCacheActor.subscribe(({ context }) => {
    const before = last;
    last = context;
    for (const kind of ['channelConversations', 'threadConversations'] as const) {
      if (before[kind] === context[kind]) continue;
      for (const [chatId, chat] of Object.entries(context[kind])) {
        const previous = before[kind][chatId];
        if (!previous || previous === chat) continue;
        const current = listAttachments(chat);
        const gone = new Map<string, string[]>();
        for (const [id, messageId] of listAttachments(previous)) {
          if (!current.has(id)) gone.set(messageId, [...(gone.get(messageId) ?? []), id]);
        }
        // A failed check keeps the files.
        void forgetDeletedAttachments(zero, gone).catch(() => undefined);
      }
    }
  });
  return () => subscription.unsubscribe();
}
