import { conversationRefFor } from '../data/conversationRef';
import type { OpenIntent } from '../intent/openIntent.types';
import { currentChatDb } from '../local/chatDb';
import { markOpen } from '../local/perf/timeline';
import { readAround, readLatest } from '../local/read';
import { scopeKey } from '../local/scope';
import { readWarmWindow } from './readWarmWindow';
import type { WarmWindow } from './warmWindow.types';

const LOCAL_WINDOW = 50;

// The local store carries its own schema version (db/schema.ts).
const LOCAL_SCHEMA = {
  storedSchemaVersion: 'local',
  expectedSchemaVersion: 'local',
  storedEntityVersion: '1',
  expectedEntityVersion: '1',
} as const;

const createdAtOf = (row: unknown): number => {
  const value = (row as { createdAt?: unknown } | null)?.createdAt;
  return typeof value === 'number' ? value : 0;
};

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

/**
 * Opens at the tail, a channel's unread boundary, or a stored message paint
 * from the local store. Null (store closed, no rows, message not stored)
 * falls back to the MMKV warm read.
 */
export const readLocalWarmWindow = (intent: OpenIntent): WarmWindow | null => {
  const db = currentChatDb();
  if (!db) {
    return null;
  }
  const started = Date.now();
  const ref = conversationRefFor(intent);
  const scope = scopeKey(ref);
  const messageAt = localMessageCreatedAt(intent);
  if (intent.hint.messageId && messageAt <= 0) {
    markOpen(intent.intentKey, 'local-read', { rows: 0, scope: ref.kind, target: 'message' });
    return null;
  }
  const boundary = ref.kind === 'channel' ? intent.hint.unreadBoundaryAt : undefined;
  const around = messageAt > 0 ? messageAt : boundary;
  let page;
  try {
    page = around
      ? readAround(db, scope, around, LOCAL_WINDOW)
      : readLatest(db, scope, LOCAL_WINDOW);
  } catch {
    return null;
  }
  const rows = page.rows;
  // A stored message lands; the unread boundary lands only if a stored row reaches it.
  const containsTarget =
    messageAt > 0 || !boundary || rows.some(row => createdAtOf(row) <= boundary);
  markOpen(intent.intentKey, 'local-read', {
    rows: rows.length,
    ms: Date.now() - started,
    scope: ref.kind,
    target: messageAt > 0 ? 'message' : boundary ? 'unread' : 'tail',
    lands: containsTarget ? 1 : 0,
  });
  if (rows.length === 0) {
    return null;
  }
  const warm = readWarmWindow(intent, {
    // Threads are stored as the `messages` of the thread entity.
    readEntity: () => (ref.kind === 'thread' ? { messages: rows } : rows),
    containsTarget: () => containsTarget,
    schema: LOCAL_SCHEMA,
    now: Date.now,
  });
  // Containment is decided here, not by readWarmWindow's MMKV matcher.
  return warm && { ...warm, containsTarget };
};
