import { transaction, type TableName } from '../base';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { Prisma } from '@prisma/client';
import type { DbTx } from '@/database/db';

/**
 * Serializable transaction retried on a write conflict (P2034), same pattern as the sharing
 * services. Private so only the named operations in this file use it, each passing its own tables.
 */
async function runTransaction<T>(
  tables: TableName[],
  reason: string,
  operation: (tx: DbTx) => Promise<T>
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await transaction(tables, reason, db, operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      const isWriteConflict = (error as { code?: string } | null)?.code === 'P2034';
      if (!isWriteConflict || attempt === 3) throw error;
    }
  }
  throw new Error('Call message title transaction retry limit exceeded');
}

/**
 * Writes the AI-generated title into the call message's `content`. The "call ended" text it
 * replaces is already in `metadata.callEndedText`, written with it when the call ended
 * (zero/utils/systemMessagesUtils.ts), so `content` is never read here: it is sealed, and copying
 * it into `metadata` (a plain JSON column) would store it readable, which the unreadable layer
 * refuses. A message without `callEndedText` (its call ended before that was written) keeps its
 * text; the title stays on the call row.
 *
 * The title is not copied into `metadata` either: it can be workspace-DEK ciphertext (the AI
 * gateway's reply), which `content` stores as it is. A `callTitle` left by the earlier code is
 * dropped, so a title the read decrypted is never written back in plaintext.
 */
export function processCallWithSummaryTx(messageId: string, title: string) {
  return runTransaction(['Message'], 'processCallWithSummary: call message title update must commit atomically; tx is not ACL-wrapped', async (tx) => {
      const message = await tx.message.findUnique({
        where: { messageId },
        select: { metadata: true },
      });
      if (!message) {
        logger.warn(`Call message ${messageId} not found for title update`);
        return;
      }
      const { callTitle: _previousTitle, ...metadata } = (message.metadata ?? {}) as Record<string, unknown>;
      if (typeof metadata.callEndedText !== 'string' || !metadata.callEndedText) {
        logger.info('call_message_title_skipped', { messageId, reason: 'no_call_ended_text' });
        return;
      }
      await tx.message.update({
        where: { messageId },
        data: { content: title, metadata: metadata as Prisma.InputJsonValue },
      });
    });
}
