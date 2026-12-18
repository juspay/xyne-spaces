import { Prisma } from '@prisma/client';
import { logger } from '@/utils/logger';
import type { Db } from '@/database/db';
import {
  findConversationMessageRefsForMetadataSync,
  findConversationsReferencingMessagesForMetadataSync,
  findMessageIdsForMetadataSync,
} from '@/bypassAcl/prismaHookServices';

const MESSAGE_WRITE_ACTIONS = new Set(['create', 'update', 'upsert', 'updateMany']);

/**
 * Prisma query extension that keeps conversation.initial_message_md and
 * conversation.parent_message_md in sync automatically.
 *
 * Covers two triggers:
 *   1. Message create/update/upsert/updateMany — re-syncs every conversation
 *      that references the affected message(s) as initialMessageId or
 *      parentMessageId.
 *   2. Conversation create/update (when initialMessageId or parentMessageId
 *      is set or changes) — populates the snapshot from the referenced message.
 *
 * Zero mutations don't go through Prisma so this only covers the
 * Prisma-direct code paths. The Zero mutation-sync handler covers the rest.
 *
 * The sync is deferred with setImmediate so that any enclosing $transaction
 * commits before the sync reads the updated state.
 *
 * The hook's own reads go through `getDb()`, the ACL-scoped client, with the
 * caller's workspace scope (bypassAcl/prismaHookServices.ts): this extension runs
 * before the ACL one (client.ts), so `args.where` is still the caller's unscoped
 * filter. Workspace scope rather than the caller's per-user read ACL, so the
 * lookup never misses a row the write itself may touch.
 */
export const messageMetadataSyncExtension = (getDb: () => Db) => Prisma.defineExtension({
  name: 'message-metadata-sync',
  query: { $allModels: { async $allOperations({ model, operation, args, query }) {
    const params = { model, action: operation, args: args as Record<string, any> | undefined };
    const next = () => query(args);

    // ── Message writes ──────────────────────────────────────────────────
    if (params.model === 'Message' && MESSAGE_WRITE_ACTIONS.has(params.action)) {
      // For updateMany the where filter may not match after the update
      // (e.g. where isDeleted=false, data isDeleted=true), so capture IDs first.
      let preQueryIds: string[] | undefined;
      if (params.action === 'updateMany') {
        try {
          preQueryIds = await findMessageIdsForMetadataSync(getDb(), params.args?.where);
        } catch (error) {
          // Skip sync for this call — but say so, or the resulting metadata
          // divergence has no trace at all.
          logger.error('message_metadata_sync_prequery_failed', {
            action: params.action,
            where: params.args?.where,
            error,
          });
        }
      }

      const result = await next();

      const messageIds = getAffectedMessageIds(params, preQueryIds);
      if (messageIds.length > 0) {
        deferSync(() => syncForMessages(getDb(), messageIds));
      }

      return result;
    }

    // ── Conversation writes ─────────────────────────────────────────────
    if (params.model === 'Conversation') {
      const result = await next();

      if (params.action === 'create') {
        const conversationId = params.args?.data?.conversationId as string | undefined;
        if (conversationId) {
          deferSync(() => syncConversation(getDb(), conversationId));
        }
      }

      if (params.action === 'update') {
        const data = params.args?.data as Record<string, unknown> | undefined;
        if (data && ('initialMessageId' in data || 'parentMessageId' in data)) {
          const conversationId = params.args?.where?.conversationId as string | undefined;
          if (conversationId) {
            deferSync(() => syncConversation(getDb(), conversationId));
          }
        }
      }

      if (params.action === 'upsert') {
        const conversationId = params.args?.where?.conversationId as string | undefined;
        if (conversationId) {
          deferSync(() => syncConversation(getDb(), conversationId));
        }
      }

      return result;
    }

    return next();
  } } },
});

function getAffectedMessageIds(
  params: { action: string; args?: Record<string, unknown> },
  preQueryIds?: string[],
): string[] {
  switch (params.action) {
    case 'create':
      return extractId(params.args?.data, 'messageId');
    case 'update':
      return extractId(params.args?.where, 'messageId');
    case 'upsert':
      return extractId(params.args?.where, 'messageId');
    case 'updateMany':
      return preQueryIds ?? [];
    default:
      return [];
  }
}

function extractId(obj: unknown, key: string): string[] {
  if (obj && typeof obj === 'object' && key in obj) {
    const val = (obj as Record<string, unknown>)[key];
    if (typeof val === 'string') return [val];
  }
  return [];
}

/** Schedule sync after the current event-loop turn (so transactions commit first). */
function deferSync(fn: () => Promise<void>): void {
  setImmediate(() => {
    fn().catch(err => {
      logger.error('[MessageMetadataSync] sync failed', { error: err });
    });
  });
}

/**
 * After a conversation is created or its initialMessageId / parentMessageId
 * changes, populate initial_message_md and parent_message_md from the
 * referenced messages.
 */
async function syncConversation(db: Db, conversationId: string): Promise<void> {
  const { messageMetadataService } = await import('@/services/messageMetadataService');

  const conversation = await findConversationMessageRefsForMetadataSync(db, conversationId);

  if (!conversation) return;

  if (conversation.initialMessageId) {
    await messageMetadataService.syncInitialMessageMd(conversationId);
  }
  if (conversation.parentMessageId) {
    await messageMetadataService.syncParentMessageMd(conversationId);
  }
}

/**
 * After a message is written, find every conversation that references it
 * as initialMessageId or parentMessageId and re-sync the snapshot.
 */
async function syncForMessages(db: Db, messageIds: string[]): Promise<void> {
  const { messageMetadataService } = await import('@/services/messageMetadataService');

  const conversations = await findConversationsReferencingMessagesForMetadataSync(db, messageIds);

  for (const conv of conversations) {
    if (conv.initialMessageId && messageIds.includes(conv.initialMessageId)) {
      await messageMetadataService.syncInitialMessageMd(conv.conversationId);
    }
    if (conv.parentMessageId && messageIds.includes(conv.parentMessageId)) {
      await messageMetadataService.syncParentMessageMd(conv.conversationId);
    }
  }
}
