import { conversationRefFor } from '../data/conversationRef';
import type { OpenIntent } from '../intent/openIntent.types';
import { currentChatDb } from './chatDb';
import { scopeKey } from './scope';

/**
 * `createdAt` of the opened message when it is stored for this surface: a
 * thread row by message id, a channel row by conversation or initial message id.
 */
export const localMessageCreatedAt = (intent: OpenIntent): number => {
  const db = currentChatDb();
  const messageId = intent.hint.messageId;
  if (!db || !messageId) {
    return 0;
  }
  const ref = conversationRefFor(intent);
  const sql =
    ref.kind === 'thread'
      ? 'SELECT createdAt FROM items WHERE scope=? AND id=? LIMIT 1'
      : "SELECT createdAt FROM items WHERE scope=? AND (id=? OR json_extract(json, '$.initialMessageId')=?) LIMIT 1";
  const params =
    ref.kind === 'thread' ? [scopeKey(ref), messageId] : [scopeKey(ref), messageId, messageId];
  try {
    return Number(db.read(sql, params)[0]?.['createdAt'] ?? 0);
  } catch {
    return 0;
  }
};

/** `createdAt` of the newest stored row for the surface, or 0. */
export const localNewestCreatedAt = (intent: OpenIntent): number => {
  const db = currentChatDb();
  if (!db) {
    return 0;
  }
  try {
    const row = db.read('SELECT MAX(createdAt) AS at FROM items WHERE scope=?', [
      scopeKey(conversationRefFor(intent)),
    ])[0];
    return Number(row?.['at'] ?? 0);
  } catch {
    return 0;
  }
};
