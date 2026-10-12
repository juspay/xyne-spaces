import { isEncryptedField } from '@xyne/shared';

import type { ChatDb, Exec } from '../db/open';
import { notifyScope } from '../scope';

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

async function mergeRange(exec: Exec, scope: string, fromAt: number, toAt: number): Promise<void> {
  const hit = await exec(
    'SELECT fromAt, toAt FROM ranges WHERE scope=? AND fromAt<=? AND toAt>=?',
    [scope, toAt, fromAt],
  );
  const lo = Math.min(fromAt, ...hit.map(r => Number(r['fromAt'])));
  const hi = Math.max(toAt, ...hit.map(r => Number(r['toAt'])));
  await exec('DELETE FROM ranges WHERE scope=? AND fromAt<=? AND toAt>=?', [scope, toAt, fromAt]);
  await exec('INSERT INTO ranges (scope, fromAt, toAt) VALUES (?,?,?)', [scope, lo, hi]);
}

/** Writes the window; a complete one also deletes missing rows inside its span and records it. */
export async function persistWindow(
  db: ChatDb,
  scope: string,
  rows: readonly unknown[],
  opts: { complete: boolean; reachedStart: boolean },
): Promise<PersistResult> {
  const sent = (rows as Raw[]).filter(r => !isPending(scope, r));
  const keep: { id: string; createdAt: number; row: Raw }[] = [];
  for (const row of sent) {
    const id = idOf(scope, row);
    const createdAt = row['createdAt'];
    if (id && typeof createdAt === 'number') keep.push({ id, createdAt, row });
  }
  const storable = keep.filter(k => !hasEncrypted(k.row));
  const skipped = rows.length - storable.length;
  let deleted = 0;

  await db.write(async exec => {
    for (let i = 0; i < storable.length; i += CHUNK) {
      const part = storable.slice(i, i + CHUNK);
      await exec(
        `INSERT INTO items (scope, id, createdAt, json) VALUES ${part.map(() => '(?,?,?,?)').join(',')}
         ON CONFLICT(scope, id) DO UPDATE SET createdAt=excluded.createdAt, json=excluded.json`,
        part.flatMap(k => [scope, k.id, k.createdAt, JSON.stringify(k.row)]),
      );
    }
    if (!opts.complete || keep.length === 0) return;
    const times = keep.map(k => k.createdAt);
    const fromAt = opts.reachedStart ? 0 : Math.min(...times);
    const toAt = Math.max(...times);
    const present = new Set(keep.map(k => k.id)); // includes rows skipped as still encrypted
    const local = await exec('SELECT id FROM items WHERE scope=? AND createdAt BETWEEN ? AND ?', [
      scope,
      fromAt,
      toAt,
    ]);
    for (const { id } of local) {
      if (present.has(String(id))) continue;
      await exec('DELETE FROM items WHERE scope=? AND id=?', [scope, id]);
      deleted += 1;
    }
    await mergeRange(exec, scope, fromAt, toAt);
  });
  notifyScope(scope);
  return { written: storable.length, deleted, skipped };
}
