import { isEncryptedField } from '@xyne/shared';

import type { ChatDb, Exec } from '../db/open';
import { deleteSentInTx, forgetSent } from '../outbox/store';
import { notifyScope } from '../scope';
import type { Span } from './spans';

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

// Spans merge when they overlap or touch (lo <= hi + 1).
async function mergeRange(exec: Exec, scope: string, { fromAt, toAt }: Span): Promise<void> {
  const near = 'WHERE scope=? AND fromAt<=? AND toAt>=?';
  const hit = await exec(`SELECT fromAt, toAt FROM ranges ${near}`, [scope, toAt + 1, fromAt - 1]);
  const lo = Math.min(fromAt, ...hit.map(r => Number(r['fromAt'])));
  const hi = Math.max(toAt, ...hit.map(r => Number(r['toAt'])));
  await exec(`DELETE FROM ranges ${near}`, [scope, toAt + 1, fromAt - 1]);
  await exec('INSERT INTO ranges (scope, fromAt, toAt) VALUES (?,?,?)', [scope, lo, hi]);
}

/** Upserts the rows; with a span, also deletes stored rows inside it that are missing and records it. */
export async function persistWindow(
  db: ChatDb,
  scope: string,
  rows: readonly unknown[],
  span: Span | null,
): Promise<PersistResult> {
  const present = new Set<string>(); // rows skipped as pending or encrypted still count as present
  const storable: { id: string; createdAt: number; row: Raw }[] = [];
  for (const row of rows as Raw[]) {
    const id = idOf(scope, row);
    if (id) present.add(id);
    const createdAt = row['createdAt'];
    if (id && typeof createdAt === 'number' && !isPending(scope, row) && !hasEncrypted(row)) {
      storable.push({ id, createdAt, row });
    }
  }
  let deleted = 0;
  // A stored row is the server's copy of a message, so a matching outbox row is sent.
  const sent = storable.map(k => k.id);

  await db.write(async exec => {
    for (let i = 0; i < storable.length; i += CHUNK) {
      const part = storable.slice(i, i + CHUNK);
      await exec(
        `INSERT INTO items (scope, id, createdAt, json) VALUES ${part.map(() => '(?,?,?,?)').join(',')}
         ON CONFLICT(scope, id) DO UPDATE SET createdAt=excluded.createdAt, json=excluded.json`,
        part.flatMap(k => [scope, k.id, k.createdAt, JSON.stringify(k.row)]),
      );
    }
    await deleteSentInTx(exec, scope, sent);
    if (!span) return;
    const local = await exec('SELECT id FROM items WHERE scope=? AND createdAt BETWEEN ? AND ?', [
      scope,
      span.fromAt,
      span.toAt,
    ]);
    for (const { id } of local) {
      if (present.has(String(id))) continue;
      await exec('DELETE FROM items WHERE scope=? AND id=?', [scope, id]);
      deleted += 1;
    }
    await mergeRange(exec, scope, span);
  });
  forgetSent(db, scope, sent);
  notifyScope(scope);
  return { written: storable.length, deleted, skipped: rows.length - storable.length };
}
