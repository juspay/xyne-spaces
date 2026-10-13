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
 * Channel and thread opens at the tail (or a channel's unread boundary) paint
 * from the local store. Null (store closed, no rows, message target) falls
 * back to the MMKV warm read.
 */
export const readLocalWarmWindow = (intent: OpenIntent): WarmWindow | null => {
  const db = currentChatDb();
  if (!db || intent.hint.messageId) {
    return null;
  }
  const started = Date.now();
  const ref = conversationRefFor(intent);
  const scope = scopeKey(ref);
  const boundary = ref.kind === 'channel' ? intent.hint.unreadBoundaryAt : undefined;
  let page;
  try {
    page = boundary
      ? readAround(db, scope, boundary, LOCAL_WINDOW)
      : readLatest(db, scope, LOCAL_WINDOW);
  } catch {
    return null;
  }
  const rows = page.rows;
  // The unread boundary lands only if a stored row sits at or before it.
  const containsTarget = !boundary || rows.some(row => createdAtOf(row) <= boundary);
  markOpen(intent.intentKey, 'local-read', {
    rows: rows.length,
    ms: Date.now() - started,
    scope: ref.kind,
    target: boundary ? 'unread' : 'tail',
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
  // readWarmWindow only checks containment for a message target.
  return warm && { ...warm, containsTarget };
};
