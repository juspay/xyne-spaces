import type { PendingMessage } from '@xyne/shared/messages';

import type { ChatDb, Exec } from '../db/open';
import { OUTBOX_COLUMNS } from '../db/schema';
import { notifyScope } from '../scope';

/**
 * queued: stored, not handed to Zero yet (offline, or waiting to be checked after a restart).
 * sending: handed to Zero by the run `runId`. accepted: the server took it; shown until its
 * stored row arrives. failed: the server rejected it; the user retries or deletes it.
 */
export type OutboxState = 'queued' | 'sending' | 'accepted' | 'failed';

/** Shared's pending shape (the row builders read it) plus the send state. */
export type OutboxEntry = PendingMessage & { state: OutboxState; runId: string };

export const scopeOfEntry = (e: PendingMessage): string =>
  e.kind === 'thread' ? `t:${e.channelId}:${e.conversationId}` : `c:${e.channelId}`;

// The id its stored row will have: a channel row is the conversation, a thread row the message.
const rowIdOf = (e: PendingMessage): string =>
  e.kind === 'thread' ? e.messageId : e.conversationId;

// Memory mirrors one database's outbox so render reads are synchronous.
let mirrored: ChatDb | null = null;
let entries = new Map<string, OutboxEntry>();
// Entries whose first write has not committed yet; nothing may send them before it does.
const saving = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();

const changed = (...scopes: string[]): void => {
  version += 1;
  new Set(scopes).forEach(notifyScope);
  listeners.forEach(l => l());
};

export const subscribeOutbox = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const outboxVersion = (): number => version;

const mirror = (db: ChatDb): Map<string, OutboxEntry> => {
  if (mirrored !== db) {
    mirrored = db;
    saving.clear();
    entries = new Map(
      db.read('SELECT json FROM outbox').map(r => {
        const entry = JSON.parse(String(r['json'])) as OutboxEntry;
        return [entry.messageId, entry];
      }),
    );
  }
  return entries;
};

export const outboxEntries = (db: ChatDb): OutboxEntry[] =>
  [...mirror(db).values()].sort((a, b) => a.timestamp - b.timestamp);

export const outboxForScope = (db: ChatDb, scope: string): OutboxEntry[] =>
  outboxEntries(db).filter(e => scopeOfEntry(e) === scope);

export const outboxEntry = (db: ChatDb, messageId: string): OutboxEntry | null =>
  mirror(db).get(messageId) ?? null;

/** The workspace's messages the server may lack: queued, or sending (maybe by an earlier run). */
export const hasUnsentMessages = (db: ChatDb, workspaceId: string): boolean =>
  [...mirror(db).values()].some(
    e => e.workspaceId === workspaceId && (e.state === 'queued' || e.state === 'sending'),
  );

/** The server's copy of the entry is stored, so the entry is done. */
export const isStoredRow = (db: ChatDb, e: PendingMessage): boolean =>
  db.read('SELECT 1 FROM items WHERE scope=? AND id=? LIMIT 1', [scopeOfEntry(e), rowIdOf(e)])
    .length > 0;

/** Committed to SQLite: safe to send. */
export const isCommitted = (messageId: string): boolean => !saving.has(messageId);

/** Adds an entry; resolves once it is committed (rejects, and forgets it, if the write fails). */
export async function putOutbox(db: ChatDb, entry: OutboxEntry): Promise<void> {
  mirror(db).set(entry.messageId, entry);
  saving.add(entry.messageId);
  changed(scopeOfEntry(entry));
  try {
    await db.write(exec =>
      exec(`INSERT INTO outbox (${OUTBOX_COLUMNS}) VALUES (?,?,?,?,?)`, [
        entry.messageId,
        scopeOfEntry(entry),
        rowIdOf(entry),
        entry.timestamp,
        JSON.stringify(entry),
      ]),
    );
  } catch (error) {
    if (mirror(db).get(entry.messageId) === entry) mirror(db).delete(entry.messageId);
    changed(scopeOfEntry(entry));
    throw error;
  } finally {
    saving.delete(entry.messageId);
  }
}

/** Updates an existing entry. An UPDATE, never an insert: a row deleted meanwhile stays deleted. */
export function patchOutbox(db: ChatDb, messageId: string, patch: Partial<OutboxEntry>): void {
  const current = mirror(db).get(messageId);
  if (!current) return;
  const next = { ...current, ...patch };
  mirror(db).set(messageId, next);
  changed(scopeOfEntry(next));
  void db
    .write(exec =>
      exec('UPDATE outbox SET createdAt=?, json=? WHERE messageId=?', [
        next.timestamp,
        JSON.stringify(next),
        messageId,
      ]),
    )
    .catch(error => console.warn('[chat-outbox] update failed:', error));
}

export function removeOutbox(db: ChatDb, messageId: string): void {
  const current = mirror(db).get(messageId);
  if (!current) return;
  mirror(db).delete(messageId);
  changed(scopeOfEntry(current));
  void db
    .write(exec => exec('DELETE FROM outbox WHERE messageId=?', [messageId]))
    .catch(error => console.warn('[chat-outbox] delete failed:', error));
}

/** Inside a sync write: the stored rows are the sent messages, so their outbox rows go. */
export async function deleteSentInTx(exec: Exec, scope: string, rowIds: string[]): Promise<void> {
  for (let i = 0; i < rowIds.length; i += 500) {
    const part = rowIds.slice(i, i + 500);
    await exec(`DELETE FROM outbox WHERE scope=? AND rowId IN (${part.map(() => '?').join(',')})`, [
      scope,
      ...part,
    ]);
  }
}

/** After that write commits: drop the same entries from memory (before the scope re-renders). */
export function forgetSent(db: ChatDb, scope: string, rowIds: readonly string[]): void {
  if (mirrored !== db || entries.size === 0) return;
  const ids = new Set(rowIds);
  let dropped = false;
  for (const entry of [...entries.values()]) {
    if (scopeOfEntry(entry) === scope && ids.has(rowIdOf(entry))) {
      entries.delete(entry.messageId);
      dropped = true;
    }
  }
  if (dropped) {
    version += 1;
    listeners.forEach(l => l());
  }
}
