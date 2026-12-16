import type { ActivityPageInfo } from '@/src/features/activity/domain/activityPaginatedQuery';
import type { ActivityLike } from '@/src/features/activity/domain/activityTypes';

import type { ChatDb, Exec } from '../db/open';
import type { OpArgs } from '../ops/kinds';
import { pendingOps } from '../ops/store';
import {
  commit,
  deleteIds,
  forget,
  mirrorAnswer,
  newBatch,
  upsert,
  type Batch,
  type RowSpec,
} from './known';

/** An activity as a query sends it: the feed's with its message, reaction, …; the unread set's with its channel. */
type Incoming = { readonly id: string; readonly [column: string]: unknown };
type Raw = Record<string, unknown>;
type Source = 'feed' | 'unread';
export type ActivityReadOp = Extract<
  OpArgs,
  { kind: 'activityRead' | 'activitiesRead' | 'missedCallsRead' }
>;
const isActivityRead = (op: OpArgs): op is ActivityReadOp =>
  op.kind === 'activityRead' || op.kind === 'activitiesRead' || op.kind === 'missedCallsRead';

/** The row's columns from `incoming`; the relationships it does not carry are kept from `stored`. */
export const mergeActivity = (stored: Raw | null, incoming: Incoming): Raw => {
  const next: Raw = { ...stored };
  for (const [key, value] of Object.entries(incoming)) if (value !== undefined) next[key] = value;
  return next;
};

const sortAtOf = (row: ActivityLike): number => Number(row.updatedAt ?? row.createdAt ?? 0);

// Each source's rows are cached apart (a row both send differs between them), merged into the
// stored row; `inFeed` once a feed page held it.
const specOf = (source: Source): RowSpec<Incoming> => ({
  sentKey: row => `${source}:${row.id}`,
  merge: (row, stored) =>
    JSON.stringify(mergeActivity(stored ? (JSON.parse(String(stored['json'])) as Raw) : null, row)),
  columns: ['inFeed'],
  values: (_row, stored) => [source === 'feed' || stored?.['inFeed'] === 1 ? 1 : 0],
});

// Deleted or marked read outside `upsert`: both sources' copies are forgotten.
const forgetActivities = (batch: Batch, ids: readonly string[]): void =>
  forget(
    batch,
    'activities',
    ids.flatMap(id => [`feed:${id}`, `unread:${id}`]),
  );

/** Inside a write: marks the stored activities read, their other columns kept. */
async function markReadIn(exec: Exec, batch: Batch, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await exec(
    `UPDATE activities SET json = json_set(json, '$.isRead', json('true'))
      WHERE id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(ids)],
  );
  forgetActivities(batch, ids);
}

// A whole stretch of the unfiltered feed: a stored row inside it that the page lacks is gone
// from the server. The stretch runs from the page's start (its first row on the first page, so a
// row newer than the page is kept) down to its last row, or to the end when the page is the last.
async function deleteMissingIn(
  exec: Exec,
  batch: Batch,
  rows: readonly Incoming[],
  range: NonNullable<ActivityPageInfo['range']>,
): Promise<void> {
  const first = rows[0] as ActivityLike & Incoming;
  const last = rows[rows.length - 1] as ActivityLike & Incoming;
  const top = range.start ?? { updatedAt: sortAtOf(first), id: first.id };
  const params: unknown[] = [top.updatedAt, top.id];
  let where = range.start ? '(sortAt, id) < (?, ?)' : '(sortAt, id) <= (?, ?)';
  if (!range.complete) {
    where += ' AND (sortAt, id) >= (?, ?)';
    params.push(sortAtOf(last), last.id);
  }
  const keep = new Set(rows.map(r => r.id));
  const gone = (await exec(`SELECT id FROM activities WHERE ${where}`, params))
    .map(r => String(r['id']))
    .filter(id => !keep.has(id));
  await deleteIds(exec, 'activities', gone);
  forgetActivities(batch, gone);
}

/**
 * A page of the activity feed (any filter). Live, changed rows are written, and an unfiltered
 * page (`range`) also removes the stored rows inside its stretch that it lacks. A cached copy only
 * fills an empty table.
 */
export async function mirrorActivityPage(
  db: ChatDb,
  rows: readonly Incoming[],
  page: ActivityPageInfo,
): Promise<void> {
  if (rows.length === 0) return;
  await mirrorAnswer(
    db,
    { key: 'activityPage', rows, isLive: page.isLive, table: 'activities' },
    async (exec, batch) => {
      if (page.isLive && page.range) await deleteMissingIn(exec, batch, rows, page.range);
      await upsert(exec, db, batch, 'activities', rows, specOf('feed'));
    },
  );
}

/**
 * My unread activities. A live answer is the whole set: a stored row marked unread that it lacks
 * was read (elsewhere, or by an op the server took) and is marked read, its other columns kept.
 * A cached copy only fills an empty table.
 */
export async function mirrorUnreadActivities(
  db: ChatDb,
  rows: readonly Incoming[],
  isLive: boolean,
): Promise<void> {
  if (!isLive && rows.length === 0) return;
  await mirrorAnswer(
    db,
    { key: 'unreadActivities', rows, isLive, table: 'activities' },
    async (exec, batch) => {
      if (isLive) {
        const keep = new Set(rows.map(r => r.id));
        const read = (await exec('SELECT id FROM activities WHERE isRead = 0'))
          .map(r => String(r['id']))
          .filter(id => !keep.has(id));
        await markReadIn(exec, batch, read);
        const first = await exec(
          "INSERT OR IGNORE INTO meta (key, value) VALUES ('unreadActivities', '1') RETURNING key",
        );
        if (first.length > 0) batch.changed.add('activities');
      }
      await upsert(exec, db, batch, 'activities', rows, specOf('unread'));
    },
  );
}

/** Rows kept past the newest; unread ones are always kept (the badges count them). */
export const ACTIVITY_ROWS = 2000;

/** Inside the trim's write: drops the read activities past the newest ACTIVITY_ROWS. */
export async function trimActivitiesIn(exec: Exec): Promise<string[]> {
  const [edge] = await exec(
    'SELECT sortAt, id FROM activities ORDER BY sortAt DESC, id DESC LIMIT 1 OFFSET ?',
    [ACTIVITY_ROWS - 1],
  );
  if (!edge) return [];
  const gone = (
    await exec('SELECT id FROM activities WHERE isRead IS NOT 0 AND (sortAt, id) < (?, ?)', [
      edge['sortAt'],
      edge['id'],
    ])
  ).map(r => String(r['id']));
  await deleteIds(exec, 'activities', gone);
  return gone;
}

/** After the trim commits. */
export function activitiesTrimmed(db: ChatDb, gone: readonly string[]): void {
  const batch = newBatch();
  forgetActivities(batch, gone);
  commit(db, batch);
}

/** Whether the op marks the activity read: its mutator's filter, as of when it was made. */
export function coversActivity(row: ActivityLike, op: OpArgs): boolean {
  if (op.kind === 'activityRead') return row.id === op.activityId;
  if (op.kind === 'missedCallsRead') {
    return row.actorAction === 'missed_call' && sortAtOf(row) <= op.timestamp;
  }
  if (op.kind !== 'activitiesRead') return false;
  return (
    (op.actorAction === undefined || row.actorAction === op.actorAction) &&
    (op.classification === undefined || row.classification === op.classification) &&
    sortAtOf(row) <= op.timestamp
  );
}

/**
 * The server took a mark-as-read: the stored rows it covers are marked read before the op goes,
 * so the counts do not show them unread again until Zero's next unread set arrives. Null for
 * other ops.
 */
export function storeActivityReads(db: ChatDb, op: OpArgs): Promise<void> | null {
  if (!isActivityRead(op)) return null;
  const ids = db.read('SELECT json FROM activities WHERE isRead = 0').flatMap(r => {
    const row = JSON.parse(String(r['json'])) as ActivityLike;
    return row.id && coversActivity(row, op) ? [row.id] : [];
  });
  if (ids.length === 0) return Promise.resolve();
  const batch = newBatch();
  return db.write(exec => markReadIn(exec, batch, ids)).then(() => commit(db, batch));
}

/** My pending mark-as-read ops, oldest first. */
export const pendingActivityReads = (db: ChatDb): ActivityReadOp[] =>
  pendingOps(db).flatMap(({ args }) => (isActivityRead(args) ? [args] : []));

/**
 * The rows with the activities a pending op marks read shown read, so a Zero refresh (offline, or
 * before the server takes the op) does not bring their unread state back. The same array when
 * none changes.
 */
export function withPendingActivityReads<T extends ActivityLike>(
  rows: readonly T[],
  ops: readonly ActivityReadOp[],
): readonly T[] {
  if (ops.length === 0) return rows;
  let changed = false;
  const shown = rows.map(row => {
    if (row.isRead || !ops.some(op => coversActivity(row, op))) return row;
    changed = true;
    return { ...row, isRead: true };
  });
  return changed ? shown : rows;
}

/** The unread activities a mark-as-read of this filter covers now, counted per channel. */
export function unreadCountsFor(
  unread: readonly ActivityLike[],
  op: Extract<OpArgs, { kind: 'activitiesRead' }>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of unread) {
    if (row.isRead || !row.channelId || !coversActivity(row, op)) continue;
    counts[row.channelId] = (counts[row.channelId] ?? 0) + 1;
  }
  return counts;
}

type Status = { channelId: string; unreadCount?: unknown; updatedAt?: unknown };

/**
 * A pending mark-as-read also takes its activities off each channel's unread count, as its
 * mutator does, until the status row has it (the mutator stamps `updatedAt` with its time).
 */
export function withPendingUnreadDrops<T extends Status>(
  statuses: T[],
  ops: readonly ActivityReadOp[],
): T[] {
  const drops = ops.flatMap(op => (op.kind === 'activitiesRead' ? [op] : []));
  if (drops.length === 0) return statuses;
  let changed = false;
  const shown = statuses.map(status => {
    const updatedAt = typeof status.updatedAt === 'number' ? status.updatedAt : 0;
    const drop = drops.reduce(
      (sum, op) => (updatedAt < op.timestamp ? sum + (op.counts[status.channelId] ?? 0) : sum),
      0,
    );
    if (drop === 0) return status;
    changed = true;
    const count = typeof status.unreadCount === 'number' ? status.unreadCount : 0;
    return { ...status, unreadCount: Math.max(0, count - drop) };
  });
  return changed ? shown : statuses;
}
