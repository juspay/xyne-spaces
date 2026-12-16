import type { ChatDb, Exec, Row as DbRow } from '../db/open';
import { directoryChanged, markLive, type DirectoryTable } from './store';

/**
 * How every list the directory keeps (users, channels and statuses, the DM list, activities) is
 * written from Zero's answers, one way for all:
 * - the sent cache: what was last sent of each row, per database, so an unchanged row costs no
 *   SQLite round trip (Zero re-sends whole arrays on any change). Updated only after a write
 *   commits, and a row deleted or changed by another writer is forgotten, so it is written when
 *   sent again;
 * - `mirrorAnswer`: an answer handled already is skipped, a cached one (not live) only fills an
 *   empty table, readers of the changed tables are told, and a live one marks its tables live;
 * - `upsert`: writes the rows whose stored form changes.
 */
type Known = { sent: Map<DirectoryTable, Map<string, string>>; answers: Map<string, unknown> };
const byDb = new WeakMap<ChatDb, Known>();

/** A write in progress: the sent-cache changes it stages (`null`: forget) and the tables it changed. */
export type Batch = {
  staged: [DirectoryTable, string, string | null][];
  changed: Set<DirectoryTable>;
};
export const newBatch = (): Batch => ({ staged: [], changed: new Set() });

const forDb = (db: ChatDb): Known => {
  let known = byDb.get(db);
  if (!known) {
    known = { sent: new Map(), answers: new Map() };
    byDb.set(db, known);
  }
  return known;
};

const sentRows = (db: ChatDb, table: DirectoryTable): Map<string, string> => {
  const { sent } = forDb(db);
  let found = sent.get(table);
  if (!found) {
    found = new Map();
    sent.set(table, found);
  }
  return found;
};

/** After the write commits: the sent cache takes its changes, and readers are told. */
export function commit(db: ChatDb, batch: Batch): void {
  if (batch.staged.length > 0) forDb(db).answers.clear(); // another answer may now differ
  for (const [table, key, json] of batch.staged) {
    if (json === null) sentRows(db, table).delete(key);
    else sentRows(db, table).set(key, json);
  }
  batch.changed.forEach(table => directoryChanged(db, table));
}

/** Rows deleted or changed outside `upsert`: forgotten, so they are written when sent again. */
export function forget(batch: Batch, table: DirectoryTable, keys: readonly string[]): void {
  keys.forEach(key => batch.staged.push([table, key, null]));
  if (keys.length > 0) batch.changed.add(table);
}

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

export const isEmpty = async (exec: Exec, table: DirectoryTable): Promise<boolean> =>
  (await exec(`SELECT 1 FROM ${table} LIMIT 1`)).length === 0;

/** Deletes the rows by id in one statement, however many (a sudden empty answer cannot stall). */
export async function deleteIds(
  exec: Exec,
  table: DirectoryTable,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await exec(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`, [
    JSON.stringify(ids),
  ]);
}

type Keyed = { readonly id: string };
/** How a table stores a row; the defaults store its own JSON as sent. */
export type RowSpec<T extends Keyed> = {
  /** The row's key in the sent cache (default its id). */
  sentKey?: (row: T) => string;
  /** What is sent of the row (default all of it). */
  shape?: (row: T) => object;
  /** The JSON to store given the stored row (default the sent JSON). */
  merge?: (row: T, stored: DbRow | undefined) => string;
  /** Other stored columns, and their values given the stored row. */
  columns?: readonly string[];
  values?: (row: T, stored: DbRow | undefined) => readonly (string | number)[];
};

const CHUNK = 500;

/** Writes the rows whose stored form changes; rows equal to what was last sent are not looked up. */
export async function upsert<T extends Keyed>(
  exec: Exec,
  db: ChatDb,
  batch: Batch,
  table: DirectoryTable,
  rows: readonly T[],
  spec: RowSpec<T> = {},
): Promise<number> {
  const { sentKey = (r: T): string => r.id, shape, merge, columns = [], values } = spec;
  const sent = sentRows(db, table);
  const todo = rows
    .map(row => ({ row, json: jsonOfRow(row, shape) }))
    .filter(({ row, json }) => sent.get(sentKey(row)) !== json);
  let written = 0;
  for (let i = 0; i < todo.length; i += CHUNK) {
    const part = todo.slice(i, i + CHUNK);
    const ids = JSON.stringify(part.map(t => t.row.id));
    const stored = new Map(
      (
        await exec(
          `SELECT id, json${columns.map(c => `, ${c}`).join('')} FROM ${table}
            WHERE id IN (SELECT value FROM json_each(?))`,
          [ids],
        )
      ).map(r => [String(r['id']), r]),
    );
    const changed = part.flatMap(({ row, json }) => {
      batch.staged.push([table, sentKey(row), json]);
      const was = stored.get(row.id);
      const next = [merge ? merge(row, was) : json, ...(values?.(row, was) ?? [])];
      const same =
        was && next.every((v, n) => v === was[n === 0 ? 'json' : (columns[n - 1] ?? '')]);
      return same ? [] : [[row.id, ...next]];
    });
    if (changed.length === 0) continue;
    const marks = `(${['?', '?', ...columns.map(() => '?')].join(',')})`;
    // Many rows per statement: a first fill of a big workspace is a few statements, not one per row.
    await exec(
      `INSERT OR REPLACE INTO ${table} (id, json${columns.map(c => `, ${c}`).join('')})
        VALUES ${changed.map(() => marks).join(',')}`,
      changed.flat(),
    );
    written += changed.length;
  }
  if (written > 0) batch.changed.add(table);
  return written;
}

// Statements run async resume on a later JS task each, so a write of many small statements waits
// behind rendering at every step. Up to this many rows a write runs on the JS thread in one go.
const SYNC_ROWS = 1000;

/** One Zero answer for a list: `key` names the list, `table` is the one a cached copy may fill. */
export type Answer = {
  key: string;
  rows: readonly unknown[];
  isLive: boolean;
  table: DirectoryTable;
  /** The tables a live answer makes live (a missing row then means none, not late). */
  live?: readonly DirectoryTable[];
  /** Whether a cached copy may fill (default: `table` is empty); a list kept by key checks its key. */
  empty?: (exec: Exec) => Promise<boolean>;
};

/**
 * Writes one answer the same way for every list: the same array with the same liveness as the
 * last answer handled costs nothing; a cached copy only fills an empty `table` (it never
 * overwrites newer rows); a live one is written by `write` as it changed.
 */
export async function mirrorAnswer(
  db: ChatDb,
  answer: Answer,
  write: (exec: Exec, batch: Batch) => Promise<unknown>,
): Promise<void> {
  const { answers } = forDb(db);
  const last = answers.get(answer.key) as [readonly unknown[], boolean] | undefined;
  if (last?.[0] === answer.rows && last[1] === answer.isLive) return;
  const batch = newBatch();
  const empty = answer.empty ?? ((exec: Exec): Promise<boolean> => isEmpty(exec, answer.table));
  await db.write(
    async exec => {
      if (answer.isLive || (await empty(exec))) await write(exec, batch);
    },
    { sync: answer.rows.length <= SYNC_ROWS },
  );
  commit(db, batch);
  answers.set(answer.key, [answer.rows, answer.isLive]);
  if (answer.isLive) answer.live?.forEach(table => markLive(db, table));
}

export const warn =
  (what: string) =>
  (error: unknown): void =>
    console.warn(`[chat-directory] ${what} failed:`, error);
