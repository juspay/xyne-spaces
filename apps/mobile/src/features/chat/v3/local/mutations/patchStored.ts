import type { ChatDb, Exec, Row } from '../db/open';
import { notifyScope } from '../scope';

export type Raw = Record<string, unknown>;
export type Stored = { scope: string; id: string; createdAt: number; json: string };
/** A stored row with its parsed JSON. */
export type Copy = Stored & { data: Raw };
/** What a row becomes; `next: null` removes it. */
export type Change = { copy: Copy; next: Raw | null };
export type Plan = (exec: Exec) => Promise<Change[]>;
/** A change that was written: `json` is the row before it, `after` the JSON written (null: removed). */
export type Applied = Stored & { after: string | null };

const COLUMNS = 'scope, id, createdAt, json';

const toCopy = (r: Row): Copy => ({
  scope: String(r['scope']),
  id: String(r['id']),
  createdAt: Number(r['createdAt']),
  json: String(r['json']),
  data: JSON.parse(String(r['json'])) as Raw,
});

export const isThreadScope = (scope: string): boolean => scope.startsWith('t:');

export async function copyOf(exec: Exec, scope: string, id: string): Promise<Copy | null> {
  const rows = await exec(`SELECT ${COLUMNS} FROM items WHERE scope=? AND id=?`, [scope, id]);
  return rows[0] ? toCopy(rows[0]) : null;
}

/** Every row of a scope, oldest first. */
export async function rowsOf(exec: Exec, scope: string): Promise<Copy[]> {
  const rows = await exec(`SELECT ${COLUMNS} FROM items WHERE scope=? ORDER BY createdAt, id`, [
    scope,
  ]);
  return rows.map(toCopy);
}

/**
 * Every stored copy of a message: the channel rows that start with it (its conversation, and
 * its copy when a reply was sent to the channel) and its row in each thread of the channel.
 * `items.messageId` (indexed) names exactly those rows.
 */
export async function copiesOfMessage(
  exec: Exec,
  messageId: string,
  channelId?: string,
): Promise<Copy[]> {
  const rows = channelId
    ? await exec(
        `SELECT ${COLUMNS} FROM items WHERE messageId=? AND (scope=? OR (scope>=? AND scope<?))`,
        [messageId, `c:${channelId}`, `t:${channelId}:`, `t:${channelId};`],
      )
    : await exec(`SELECT ${COLUMNS} FROM items WHERE messageId=?`, [messageId]);
  return rows.map(toCopy);
}

/**
 * Writes the planned changes inside a transaction already open; with `only`, just those of that
 * scope. Readers are not told: the caller notifies the scopes of what it returns once it commits.
 */
export async function applyPlanIn(exec: Exec, plan: Plan, only?: string): Promise<Applied[]> {
  const applied: Applied[] = [];
  for (const { copy, next } of await plan(exec)) {
    if (only !== undefined && copy.scope !== only) continue;
    const after = next === null ? null : JSON.stringify(next);
    if (after === copy.json) continue;
    if (after === null)
      await exec('DELETE FROM items WHERE scope=? AND id=?', [copy.scope, copy.id]);
    else await exec('UPDATE items SET json=? WHERE scope=? AND id=?', [after, copy.scope, copy.id]);
    applied.push({
      scope: copy.scope,
      id: copy.id,
      createdAt: copy.createdAt,
      json: copy.json,
      after,
    });
  }
  return applied;
}

/** Writes the planned changes in one transaction and tells the scopes that changed. */
export async function applyPlan(db: ChatDb, plan: Plan): Promise<Applied[]> {
  const applied = await db.write(exec => applyPlanIn(exec, plan));
  new Set(applied.map(a => a.scope)).forEach(notifyScope);
  return applied;
}

/** Puts the rows back as they were, unless a newer write (the server's) changed them since. */
export async function rollbackApplied(db: ChatDb, applied: readonly Applied[]): Promise<void> {
  const restored = new Set<string>();
  await db.write(async exec => {
    for (const a of [...applied].reverse()) {
      const now = (await copyOf(exec, a.scope, a.id))?.json ?? null;
      if (now !== a.after) continue;
      if (now === null) {
        await exec('INSERT INTO items (scope, id, createdAt, json) VALUES (?,?,?,?)', [
          a.scope,
          a.id,
          a.createdAt,
          a.json,
        ]);
      } else {
        await exec('UPDATE items SET json=? WHERE scope=? AND id=?', [a.json, a.scope, a.id]);
      }
      restored.add(a.scope);
    }
  });
  restored.forEach(notifyScope);
}
