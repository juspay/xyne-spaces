import { useCallback, useEffect, useMemo } from 'react';

import { chatDbFor } from '../chatDb';
import type { ChatDb, Exec } from '../db/open';
import { deleteIds, forget, mirrorAnswer, upsert, warn, type Batch } from './known';
import { directoryVersion } from './store';
import { useOpsVersion, useOwnerDb, useStoredRead } from './useStored';

/**
 * Lists stored as whole answers of a Zero query (links, files, pinned, bookmarks, a message
 * preview), one table for all: each answer under its query key, its rows in the answer's order.
 */

/** A Zero query request, as `queries.x(args)` makes it. */
export type QueryRequest = { query: { queryName: string }; args: unknown };

/** The key an answer is stored under: the query and all its args (the file is the owner's). */
export const queryKeyOf = ({ query, args }: QueryRequest): string =>
  `${query.queryName}:${JSON.stringify(args ?? null)}`;

/**
 * A paged list (Sent, call history) is kept under one key: its query without `start` and
 * `limit`, every page Zero gives it merged there, `pos` its sort time (newest first).
 */
const PAGED = ':pages';
export const pagedKeyOf = ({ query, args }: QueryRequest): string => {
  const { start: _start, limit: _limit, ...rest } = (args ?? {}) as Record<string, unknown>;
  return `${queryKeyOf({ query, args: rest })}${PAGED}`;
};

const keyIsEmpty =
  (queryKey: string) =>
  async (exec: Exec): Promise<boolean> =>
    (await exec('SELECT 1 FROM query_rows WHERE queryKey=? LIMIT 1', [queryKey])).length === 0;

/**
 * One answer of a list query. Live, it is the key's whole list: a stored row it lacks is deleted,
 * and each row takes its place in the answer. A cached copy only fills an empty key (other keys
 * do not count). Rows unchanged in content and place are not written.
 */
export async function mirrorQueryAnswer<T>(
  db: ChatDb,
  queryKey: string,
  rows: readonly T[],
  idOf: (row: T) => string,
  isLive: boolean,
): Promise<void> {
  const answer = { key: `query:${queryKey}`, rows, isLive, table: 'query_rows' as const };
  await mirrorAnswer(db, { ...answer, empty: keyIsEmpty(queryKey) }, (exec, batch) =>
    writeQueryRows(exec, db, batch, queryKey, rows, idOf, isLive),
  );
}

// Writes an answer under its key; a whole (live) one also deletes the stored rows it lacks.
async function writeQueryRows<T>(
  exec: Exec,
  db: ChatDb,
  batch: Batch,
  queryKey: string,
  rows: readonly T[],
  idOf: (row: T) => string,
  whole: boolean,
): Promise<void> {
  const keyed = rows.map((row, pos) => ({ id: `${queryKey}|${idOf(row)}`, pos, row }));
  if (whole) {
    const keep = new Set(keyed.map(k => k.id));
    const gone = (await exec('SELECT id FROM query_rows WHERE queryKey=?', [queryKey]))
      .map(r => String(r['id']))
      .filter(id => !keep.has(id));
    await deleteIds(exec, 'query_rows', gone);
    forget(batch, 'query_rows', gone);
  }
  await upsert(exec, db, batch, 'query_rows', keyed, {
    shape: k => [k.pos, k.row], // a row that only moved is written too
    merge: k => JSON.stringify(k.row),
    columns: ['queryKey', 'pos'],
    values: k => [queryKey, k.pos],
  });
}

/**
 * Inside a write: the answer stored under the key, changed by `patch` (an op the server took) and
 * written back whole. A key with nothing stored is left alone: no list is made up.
 */
export async function patchQueryRowsIn<T>(
  exec: Exec,
  db: ChatDb,
  batch: Batch,
  queryKey: string,
  idOf: (row: T) => string,
  patch: (rows: readonly T[]) => readonly T[],
): Promise<void> {
  const rows = (
    await exec('SELECT json FROM query_rows WHERE queryKey=? ORDER BY pos', [queryKey])
  ).map(r => JSON.parse(String(r['json'])) as T);
  if (rows.length === 0) return;
  const next = patch(rows);
  if (next !== rows) await writeQueryRows(exec, db, batch, queryKey, next, idOf, true);
}

/** A page of a paged list, fetched from `start` (null: the top); `complete`: shorter than a page. */
export type QueryPage = {
  isLive: boolean;
  start: { at: number; id: string } | null;
  complete: boolean;
};
/** A paged list's row id and sort time (its query's order: time, then id, newest first). */
export type PagedSpec<T> = { idOf: (row: T) => string; atOf: (row: T) => number };
type PagedRow<T> = { id: string; at: number; row: T };

// A live page is the whole list from its start down to its last row (or to the end when
// complete): a stored row inside that stretch it lacks is gone. On the first page the stretch
// starts at its first row, so a row newer than the page is kept.
async function deleteMissingIn<T>(
  exec: Exec,
  batch: Batch,
  queryKey: string,
  keyed: readonly PagedRow<T>[],
  page: QueryPage,
): Promise<void> {
  const first = keyed[0] as PagedRow<T>;
  const last = keyed[keyed.length - 1] as PagedRow<T>;
  const params: unknown[] = page.start
    ? [queryKey, page.start.at, `${queryKey}|${page.start.id}`]
    : [queryKey, first.at, first.id];
  let where = page.start ? '(pos, id) < (?, ?)' : '(pos, id) <= (?, ?)';
  if (!page.complete) {
    where += ' AND (pos, id) >= (?, ?)';
    params.push(last.at, last.id);
  }
  const keep = new Set(keyed.map(k => k.id));
  const gone = (await exec(`SELECT id FROM query_rows WHERE queryKey=? AND ${where}`, params))
    .map(r => String(r['id']))
    .filter(id => !keep.has(id));
  await deleteIds(exec, 'query_rows', gone);
  forget(batch, 'query_rows', gone);
}

/**
 * A page of a paged list, merged under its key. Live, changed rows are written and the stored
 * rows inside its stretch that it lacks are deleted (an empty page deletes nothing). A cached
 * copy only fills an empty key.
 */
export async function mirrorQueryPage<T>(
  db: ChatDb,
  queryKey: string,
  rows: readonly T[],
  { idOf, atOf }: PagedSpec<T>,
  page: QueryPage,
): Promise<void> {
  if (rows.length === 0) return;
  const keyed = rows.map(row => ({ id: `${queryKey}|${idOf(row)}`, at: atOf(row), row }));
  const key = `query:${queryKey}:${JSON.stringify(page.start)}`;
  const answer = { key, rows, isLive: page.isLive, table: 'query_rows' as const };
  await mirrorAnswer(db, { ...answer, empty: keyIsEmpty(queryKey) }, async (exec, batch) => {
    if (page.isLive) await deleteMissingIn(exec, batch, queryKey, keyed, page);
    await upsert(exec, db, batch, 'query_rows', keyed, {
      shape: k => k.row as object,
      columns: ['queryKey', 'pos'],
      values: k => [queryKey, k.at],
    });
  });
}

/** Where a paged list writes each page Zero gives it; nothing while another owner's is open. */
export function storeQueryPage<T>(
  owner: { userId: string; workspaceId: string },
  queryKey: string,
  rows: readonly T[],
  spec: PagedSpec<T>,
  page: QueryPage,
): void {
  if (rows.length === 0) return;
  void chatDbFor(owner)
    ?.then(db => mirrorQueryPage(db, queryKey, rows, spec, page))
    .catch(warn('list page write'));
}

// Per database and key: the last read, kept while its rows' JSON is unchanged.
type Read = { version: number; json: string; rows: readonly unknown[] };
const reads = new WeakMap<ChatDb, Map<string, Read>>();

/**
 * The rows stored under the key, in the answer's order (a paged list's: newest first); the same
 * array until they change.
 */
export function readQueryRows<T>(db: ChatDb, queryKey: string): readonly T[] {
  let byKey = reads.get(db);
  if (!byKey) {
    byKey = new Map();
    reads.set(db, byKey);
  }
  const version = directoryVersion('query_rows');
  const last = byKey.get(queryKey);
  if (last?.version === version) return last.rows as readonly T[];
  const order = queryKey.endsWith(PAGED) ? 'pos DESC, id DESC' : 'pos';
  const found = db
    .read(`SELECT json FROM query_rows WHERE queryKey=? ORDER BY ${order}`, [queryKey])
    .map(r => String(r['json']));
  const json = found.join('\n'); // JSON text holds no raw newline
  const rows = last?.json === json ? last.rows : found.map(j => JSON.parse(j) as unknown);
  byKey.set(queryKey, { version, json, rows });
  return rows as readonly T[];
}

export type Owner = { userId: string | undefined; workspaceId: string | null | undefined };
/** Zero's answer: its rows (undefined: none yet) and whether it is the server's. */
export type ListAnswer<T> = { rows: readonly T[] | undefined; isLive: boolean };
/** What a list shows: the stored rows once any are, else Zero's; my pending work laid over. */
export type StoredList<T> = { rows: readonly T[]; source: 'local' | 'zero' };

const NONE: readonly never[] = [];

/**
 * A paged list's stored rows for the owner, newest first (see `mirrorQueryPage`); null while off
 * or before the owner's database opens (then it subscribes to nothing).
 */
export function useStoredPages<T>(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  queryKey: string,
): readonly T[] | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const read = useCallback((d: ChatDb) => readQueryRows<T>(d, queryKey), [queryKey]);
  return useStoredRead<readonly T[] | null>(db, ['query_rows'], read, null);
}

/**
 * A list query's answer from SQLite, for the owner: Zero's answer is written there first (see
 * `mirrorQueryAnswer`), and `overlay` (a stable function) lays my pending ops over what is shown.
 * Null while off or before the owner's database opens; then it subscribes to nothing.
 */
export function useStoredQuery<T>(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  request: QueryRequest,
  { rows, isLive }: ListAnswer<T>,
  idOf: (row: T) => string,
  overlay?: (db: ChatDb, rows: readonly T[]) => readonly T[],
): StoredList<T> | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const queryKey = db ? queryKeyOf(request) : '';
  useEffect(() => {
    if (db && rows) mirrorQueryAnswer(db, queryKey, rows, idOf, isLive).catch(warn('list write'));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `idOf` is fixed per list
  }, [db, queryKey, rows, isLive]);
  const read = useCallback((d: ChatDb) => readQueryRows<T>(d, queryKey), [queryKey]);
  const stored = useStoredRead(db, ['query_rows'], read, NONE);
  const ops = useOpsVersion(enabled && overlay !== undefined);
  return useMemo(() => {
    if (!db) return null;
    const local = stored.length > 0;
    const shown = local ? stored : (rows ?? NONE);
    return { rows: overlay ? overlay(db, shown) : shown, source: local ? 'local' : 'zero' };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
  }, [db, stored, rows, overlay, ops]);
}
