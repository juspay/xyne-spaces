import type { ChatDb, Exec } from '../db/open';
import { OPS_COLUMNS } from '../db/schema';
import type { Applied } from '../mutations/patchStored';
import { channelOf, rowOf, type OpEntry } from './kinds';

// Memory mirrors one database's ops so render and sync reads are synchronous.
let mirrored: ChatDb | null = null;
let entries = new Map<string, OpEntry>();
// Ops whose first write has not committed yet; nothing may send them before it does.
const saving = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();

const changed = (): void => {
  version += 1;
  listeners.forEach(l => l());
};

export const subscribeOps = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const opsVersion = (): number => version;

const jsonOf = (e: OpEntry): string =>
  JSON.stringify({
    tried: e.tried,
    retries: e.retries,
    clientFails: e.clientFails,
    nextAttemptAt: e.nextAttemptAt,
    applied: e.applied,
    args: e.args,
  });

const scopeColumn = (e: OpEntry): string => {
  const channelId = channelOf(e.args);
  return channelId ? `c:${channelId}` : '';
};

const mirror = (db: ChatDb): Map<string, OpEntry> => {
  if (mirrored !== db) {
    mirrored = db;
    saving.clear();
    entries = new Map(
      // `_rowid_`, the insert order: `rowid` would name the `rowId` column (names ignore case).
      db.read(`SELECT id, state, createdAt, json FROM ops ORDER BY createdAt, _rowid_`).map(r => {
        const rest = JSON.parse(String(r['json'])) as Omit<OpEntry, 'id' | 'createdAt' | 'state'>;
        const entry: OpEntry = {
          ...rest,
          id: String(r['id']),
          createdAt: Number(r['createdAt']),
          state: r['state'] === 'sending' ? 'sending' : 'queued',
        };
        return [entry.id, entry];
      }),
    );
  }
  return entries;
};

/** Every pending op, oldest first. */
export const pendingOps = (db: ChatDb): OpEntry[] => [...mirror(db).values()];

/** Pending ops that may change rows of `channelId`'s scopes (those that did not name one may). */
export const opsForChannel = (db: ChatDb, channelId: string): OpEntry[] => {
  const all = mirror(db);
  if (all.size === 0) return [];
  return [...all.values()].filter(e => {
    const own = channelOf(e.args);
    return own === null || own === channelId;
  });
};

export const opOf = (db: ChatDb, id: string): OpEntry | undefined => mirror(db).get(id);

/** Committed to SQLite: safe to send. */
export const isCommitted = (id: string): boolean => !saving.has(id);

/** Inside the transaction that patches the rows: the op is stored with the patch or not at all. */
export async function insertOpIn(exec: Exec, entry: OpEntry): Promise<void> {
  await exec(`INSERT INTO ops (${OPS_COLUMNS}) VALUES (?,?,?,?,?,?,?)`, [
    entry.id,
    scopeColumn(entry),
    rowOf(entry.args),
    entry.args.kind,
    entry.state,
    entry.createdAt,
    jsonOf(entry),
  ]);
}

/** Holds the op in memory while its write is open; `commit` or `abort` ends that. */
export function beginOp(db: ChatDb, entry: OpEntry): void {
  mirror(db).set(entry.id, entry);
  saving.add(entry.id);
  changed();
}

export function commitOp(db: ChatDb, entry: OpEntry): void {
  mirror(db).set(entry.id, entry);
  saving.delete(entry.id);
  changed();
}

export function abortOp(db: ChatDb, id: string): void {
  mirror(db).delete(id);
  saving.delete(id);
  changed();
}

/** An UPDATE, never an insert: an op removed meanwhile stays removed. */
export function patchOp(
  db: ChatDb,
  id: string,
  patch: Partial<Pick<OpEntry, 'state' | 'tried' | 'retries' | 'clientFails' | 'nextAttemptAt'>>,
): void {
  const current = mirror(db).get(id);
  if (!current) return;
  const next = { ...current, ...patch };
  mirror(db).set(id, next);
  changed();
  void db
    .write(exec =>
      exec('UPDATE ops SET state=?, json=? WHERE id=?', [next.state, jsonOf(next), id]),
    )
    .catch(error => console.warn('[chat-ops] update failed:', error));
}

/**
 * Inside a sync write that put a pending op's patch on a new server row: the op's undo record
 * now starts from that server row, so a rejection restores the latest one. Memory is updated
 * without a notification: nothing renders `applied`.
 */
export async function restampApplied(
  exec: Exec,
  db: ChatDb,
  id: string,
  reapplied: readonly Applied[],
): Promise<void> {
  const current = mirror(db).get(id);
  if (!current) return;
  const applied = [...current.applied];
  for (const r of reapplied) {
    const at = applied.findIndex(a => a.scope === r.scope && a.id === r.id);
    if (at >= 0) applied[at] = { ...r, createdAt: applied[at]?.createdAt ?? r.createdAt };
    else applied.push(r);
  }
  const next = { ...current, applied };
  mirror(db).set(id, next);
  await exec('UPDATE ops SET json=? WHERE id=?', [jsonOf(next), id]);
}

export function removeOp(db: ChatDb, id: string): void {
  if (!mirror(db).delete(id)) return;
  changed();
  void db
    .write(exec => exec('DELETE FROM ops WHERE id=?', [id]))
    .catch(error => console.warn('[chat-ops] delete failed:', error));
}

/**
 * Back to `queued` for `sending` ops that no live send is following: those of an earlier run
 * (at startup), or all of this run's once the live sends are dropped because Zero was rebuilt or lost
 * its connection (its in-memory copy of the mutation is gone, or would replay on top of a resend).
 */
export function requeueSending(db: ChatDb, followed: (id: string) => boolean): void {
  for (const e of [...mirror(db).values()]) {
    if (e.state === 'sending' && !followed(e.id)) patchOp(db, e.id, { state: 'queued' });
  }
}
