import type { ChatDb } from '../db/open';
import type { DirectoryTable } from './store';

/**
 * What the mirror last wrote, per database: each table's id → JSON, and the last live
 * emission it handled. Zero re-sends the whole users array on every change anywhere in it;
 * comparing in memory means an unchanged emission costs no SQLite round trip. Updated only after
 * a write commits (`commit`), and every writer of these tables goes through the mirror.
 */
type Known = { rows: Map<DirectoryTable, Map<string, string>>; emissions: Map<string, unknown> };
const byDb = new WeakMap<ChatDb, Known>();
/** A change a write staged: `null` is a deleted row. */
export type Staged = [DirectoryTable, string, string | null][];

const forDb = (db: ChatDb): Known => {
  let known = byDb.get(db);
  if (!known) {
    known = { rows: new Map(), emissions: new Map() };
    byDb.set(db, known);
  }
  return known;
};

export const knownRows = (db: ChatDb, table: DirectoryTable): Map<string, string> => {
  const { rows } = forDb(db);
  let found = rows.get(table);
  if (!found) {
    found = new Map();
    rows.set(table, found);
  }
  return found;
};

export function commit(db: ChatDb, staged: Staged): void {
  if (staged.length > 0) forDb(db).emissions.clear(); // another table's emission may now differ
  for (const [table, id, json] of staged) {
    if (json === null) knownRows(db, table).delete(id);
    else knownRows(db, table).set(id, json);
  }
}

// The same array object and liveness as the last emission handled: nothing to do.
export const isHandled = (
  db: ChatDb,
  key: string,
  rows: readonly unknown[],
  live: boolean,
): boolean => {
  const last = forDb(db).emissions.get(key) as [readonly unknown[], boolean] | undefined;
  return last?.[0] === rows && last[1] === live;
};

export const markHandled = (
  db: ChatDb,
  key: string,
  rows: readonly unknown[],
  live: boolean,
): void => {
  forDb(db).emissions.set(key, [rows, live]);
};

// Unchanged rows arrive as the same objects, so each is serialized once.
const jsonByRow = new WeakMap<object, string>();
export function jsonOfRow<T extends object>(row: T, shape: (row: T) => object = r => r): string {
  let json = jsonByRow.get(row);
  if (json === undefined) {
    json = JSON.stringify(shape(row));
    jsonByRow.set(row, json);
  }
  return json;
}
