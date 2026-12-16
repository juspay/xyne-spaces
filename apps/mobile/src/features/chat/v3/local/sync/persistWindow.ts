import { isEncryptedField } from '@xyne/shared';

import type { ChatDb, Exec } from '../db/open';
import { deleteSentInTx, forgetSent, outboxForScope } from '../outbox/store';
import { reapplyPending } from '../ops/reapply';
import { notifyScope } from '../scope';
import { zeroShapedJson } from './rowShape';
import type { ConfirmedSpan, Span } from './spans';

type Raw = Record<string, unknown>;
export type PersistResult = { written: number; deleted: number; skipped: number };

const isThread = (scope: string): boolean => scope.startsWith('t:');
// Thread rows are messages (messageId); channel rows are conversations (conversationId).
const idOf = (scope: string, row: Raw): string | null => {
  const id = row[isThread(scope) ? 'messageId' : 'conversationId'];
  return typeof id === 'string' && id ? id : null;
};

// Unsent rows are built by shared pendingRows: threads carry isSent=false, channels write it into initial_message_md.
const isPending = (scope: string, row: Raw): boolean =>
  isThread(scope)
    ? row['isSent'] === false
    : typeof row['initial_message_md'] === 'string' &&
      /^isSent: false$/m.test(row['initial_message_md']);

const hasEncrypted = (v: unknown): boolean =>
  isEncryptedField(v) || (!!v && typeof v === 'object' && Object.values(v).some(hasEncrypted));

const CHUNK = 200;
// The most rows a write takes on the JS thread: a page of new messages, the newest page.
const SYNC_WRITE_ROWS = 100;

// Zero re-sends the objects of rows that did not change, so their JSON is taken once. Stored in
// the shape Zero's schema gives it, so a row fetched over HTTP and the same row from Zero compare
// equal. Keyed by the row alone: a row object belongs to one kind of scope, so to one table.
const jsonOfRow = new WeakMap<object, string>();
const jsonOf = (row: Raw, table: string): string => {
  let json = jsonOfRow.get(row);
  if (json === undefined) {
    json = zeroShapedJson(row, table);
    jsonOfRow.set(row, json);
  }
  return json;
};

// The rows whose stored JSON differs (or is missing). Compared inside SQLite so the stored rows
// never cross to JS: a re-sent page that changed in one row costs one row's worth.
async function differing(
  exec: Exec,
  scope: string,
  rows: { id: string; json: string }[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const hit = await exec(
      `WITH incoming(id, json) AS (VALUES ${part.map(() => '(?,?)').join(',')})
       SELECT incoming.id AS id FROM incoming
       LEFT JOIN items ON items.scope=? AND items.id=incoming.id
       WHERE items.json IS NOT incoming.json`,
      [...part.flatMap(k => [k.id, k.json]), scope],
    );
    hit.forEach(r => found.add(String(r['id'])));
  }
  return found;
}

// Spans merge when they overlap or touch (lo <= hi + 1); true when that changed the stored ones.
async function mergeRange(exec: Exec, scope: string, { fromAt, toAt }: Span): Promise<boolean> {
  const near = 'WHERE scope=? AND fromAt<=? AND toAt>=?';
  const hit = await exec(`SELECT fromAt, toAt FROM ranges ${near}`, [scope, toAt + 1, fromAt - 1]);
  const lo = Math.min(fromAt, ...hit.map(r => Number(r['fromAt'])));
  const hi = Math.max(toAt, ...hit.map(r => Number(r['toAt'])));
  const [only] = hit;
  if (hit.length === 1 && Number(only?.['fromAt']) === lo && Number(only?.['toAt']) === hi) {
    return false;
  }
  await exec(`DELETE FROM ranges ${near}`, [scope, toAt + 1, fromAt - 1]);
  await exec('INSERT INTO ranges (scope, fromAt, toAt) VALUES (?,?,?)', [scope, lo, hi]);
  return true;
}

// When this run last wrote a row, so a stretch past an answer's newest row only loses rows that
// were stored before that answer arrived (a newer fetch's row is not missing, a deleted one is).
const WRITTEN_KEEP_MS = 5 * 60_000;
const writtenAt = new Map<string, number>();
const writtenKey = (scope: string, id: string): string => `${scope}\u0000${id}`;
const noteWritten = (scope: string, ids: readonly string[], at: number): void => {
  if (writtenAt.size > 5_000) {
    for (const [key, time] of writtenAt) if (at - time > WRITTEN_KEEP_MS) writtenAt.delete(key);
  }
  ids.forEach(id => writtenAt.set(writtenKey(scope, id), at));
};

/** Sign-out or owner change: another database's writes say nothing about this one. */
export const forgetWrites = (): void => writtenAt.clear();

/**
 * Upserts the rows that differ from the stored ones; with a span, also deletes stored rows inside it that are missing and records it.
 * A still-encrypted row is not stored, so a span over it would hide the row for good: the page
 * is then written without one, and the live query confirms it once the row arrives decrypted.
 * Readers are told only when something changed: a live query re-sends its whole page on every
 * change anywhere in it.
 */
export async function persistWindow(
  db: ChatDb,
  scope: string,
  rows: readonly unknown[],
  span: ConfirmedSpan | null,
  receivedAt: number = Date.now(),
): Promise<PersistResult> {
  const present = new Set<string>(); // an unsent row still counts as present
  const storable: { id: string; createdAt: number; row: Raw }[] = [];
  let encrypted = false;
  for (const row of rows as Raw[]) {
    const id = idOf(scope, row);
    if (id) present.add(id);
    const createdAt = row['createdAt'];
    if (!id || typeof createdAt !== 'number' || isPending(scope, row)) continue;
    if (hasEncrypted(row)) encrypted = true;
    else storable.push({ id, createdAt, row });
  }
  let deleted = 0;
  let written = 0;
  let spanChanged = false;
  // A stored row is the server's copy of a message, so a matching outbox row is sent.
  const sent = storable.map(k => k.id);
  const unsent = outboxForScope(db, scope).length;

  const persist = async (exec: Exec): Promise<void> => {
    // The incoming JSON wins whatever is stored, so a locally patched row is replaced by a differing echo;
    // the pending ops' patches go back on it below.
    const table = isThread(scope) ? 'messages' : 'conversations';
    const withJson = storable.map(k => ({ ...k, json: jsonOf(k.row, table) }));
    const differs = await differing(exec, scope, withJson);
    const changed = withJson.filter(k => differs.has(k.id));
    written = changed.length;
    for (let i = 0; i < changed.length; i += CHUNK) {
      const part = changed.slice(i, i + CHUNK);
      await exec(
        `INSERT INTO items (scope, id, createdAt, json) VALUES ${part.map(() => '(?,?,?,?)').join(',')}
         ON CONFLICT(scope, id) DO UPDATE SET createdAt=excluded.createdAt, json=excluded.json`,
        part.flatMap(k => [scope, k.id, k.createdAt, k.json]),
      );
    }
    await deleteSentInTx(exec, scope, sent);
    if (written > 0) await reapplyPending(exec, db, scope);
    noteWritten(
      scope,
      changed.map(k => k.id),
      Date.now(),
    );
    if (!span || encrypted) return;
    const local = await exec(
      'SELECT id, createdAt FROM items WHERE scope=? AND createdAt BETWEEN ? AND ?',
      [scope, span.fromAt, span.toAt],
    );
    for (const row of local) {
      const id = String(row['id']);
      if (present.has(id)) continue;
      // Past the newest row answered, only a row stored before the answer arrived is missing.
      const pastNewest = span.deleteTo !== undefined && Number(row['createdAt']) > span.deleteTo;
      if (pastNewest && (writtenAt.get(writtenKey(scope, id)) ?? 0) > receivedAt) continue;
      await exec('DELETE FROM items WHERE scope=? AND id=?', [scope, id]);
      deleted += 1;
    }
    spanChanged = await mergeRange(exec, scope, span);
  };
  // A page of new messages is written in one go, so it is read back on the next render instead of
  // waiting behind rendering between statements. A big one (a long view, a whole thread) stays
  // async: written at once it would hold the JS thread.
  await db.write(persist, { sync: storable.length <= SYNC_WRITE_ROWS });
  forgetSent(db, scope, sent);
  const sentNow = unsent !== outboxForScope(db, scope).length;
  if (written > 0 || deleted > 0 || spanChanged || sentNow) notifyScope(scope);
  return { written, deleted, skipped: rows.length - storable.length };
}
