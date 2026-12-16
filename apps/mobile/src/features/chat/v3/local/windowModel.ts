import type { ChatDb } from './db/open';
import {
  readAround,
  readLatest,
  readLatestFrom,
  readNewer,
  readOlder,
  readRange,
  type Cursor,
  type Page,
} from './read';
import type { SyncRequest } from './sync/requests';

/** Rows in the first read of a channel window, and per local extension. */
export const INITIAL_LIMIT = 50;
export const EXTEND_LIMIT = 25;
// A thread is read whole (the parent ticket is injected into its first row).
const THREAD_LIMIT = 1000;
const RANGE_CAP = 1000;
const LIVE_STEP = 50;

/** Where an open starts: the newest rows, or the rows around a time. */
export type Plan = { kind: 'tail' } | { kind: 'around'; at: number };
/** Rows loaded so far, after the user scrolled: from `low` to `high` (null follows the newest). */
export type Range = { low: Cursor; high: Cursor | null };
export type Step = { range: Range | null; request: SyncRequest | null };

export const TAIL: Plan = { kind: 'tail' };

const isThread = (scope: string): boolean => scope.startsWith('t:');

export function cursorOf(scope: string, row: unknown): Cursor | null {
  const r = (row ?? {}) as Record<string, unknown>;
  const id = r[isThread(scope) ? 'messageId' : 'conversationId'];
  return typeof id === 'string' && typeof r['createdAt'] === 'number'
    ? { createdAt: r['createdAt'], id }
    : null;
}

/**
 * A named message opens around it. The unread boundary opens around it when stored rows reach
 * it, or when online (its rows are then fetched, as for a jump); offline it opens at the tail,
 * so a stored chat still paints at once.
 */
export function planFor(
  db: ChatDb,
  scope: string,
  input: { anchorAt: number; boundaryAt?: number | undefined; online?: boolean },
): Plan {
  if (isThread(scope)) return TAIL;
  if (input.anchorAt > 0) return { kind: 'around', at: input.anchorAt };
  const at = input.boundaryAt;
  return at && (input.online || readAround(db, scope, at, INITIAL_LIMIT).rows.length > 0)
    ? { kind: 'around', at }
    : TAIL;
}

/**
 * Whether sync's answer makes the window the live one. An unread open on the tail (planned
 * while offline) whose rows do not reach the boundary is not: the divider would sit above the
 * window's oldest row, not at the boundary.
 */
export function isWindowLive(
  synced: boolean,
  plan: Plan,
  boundaryAt: number | undefined,
  hasCoverage: boolean,
): boolean {
  return synced && (plan.kind === 'around' || boundaryAt === undefined || hasCoverage);
}

/**
 * An unread open fetches the stretch around its boundary until stored rows lie past it: rows
 * on one side, or a covering span with nothing after, do not show what happened since.
 */
export function needsRowsPastBoundary(plan: Plan, page: Page): boolean {
  if (plan.kind !== 'around') return false;
  const at = plan.at;
  return (
    page.rows.length === 0 ||
    (page.gapAfter && !page.rows.some(r => Number((r as { createdAt?: number }).createdAt) > at))
  );
}

/**
 * `floor` is the oldest row of a live tail window: the window keeps it while new messages come
 * in, as V2's grows, instead of dropping a row at its top for each one, also while the newest
 * row has no span. Only a gap opening between the floor and the newest rows drops it (see
 * `floorToPin`).
 */
export function readWindow(
  db: ChatDb,
  scope: string,
  plan: Plan,
  range: Range | null,
  floor: Cursor | null = null,
): Page {
  if (range) return readRange(db, scope, range.low, range.high, RANGE_CAP);
  if (plan.kind === 'around') return readAround(db, scope, plan.at, INITIAL_LIMIT);
  if (isThread(scope)) return readLatest(db, scope, THREAD_LIMIT);
  return (
    (floor && readLatestFrom(db, scope, floor, RANGE_CAP)) ?? readLatest(db, scope, INITIAL_LIMIT)
  );
}

/**
 * The floor a live tail window pins: its first row, when that is not the floor already. A read
 * that could not keep the floor (a span now starts above it) starts higher, and the floor moves
 * up to that row, so the window grows from there instead of sliding for the rest of the open.
 */
export const floorToPin = (floor: Cursor | null, first: Cursor | null): Cursor | null =>
  first && (floor?.id !== first.id || floor.createdAt !== first.createdAt) ? first : null;

/** Extends the window by older stored rows; asks for a page when it ends at a gap. */
export function olderStep(
  db: ChatDb,
  scope: string,
  plan: Plan,
  range: Range | null,
  page: Page,
): Step | null {
  const first = cursorOf(scope, page.rows[0]);
  const last = cursorOf(scope, page.rows[page.rows.length - 1]);
  if (!first || !last) return null;
  const older = readOlder(db, scope, first, EXTEND_LIMIT);
  const oldest = cursorOf(scope, older.rows[0]);
  const edge = oldest ?? first;
  const gap = oldest ? older.gapBefore : page.gapBefore;
  return {
    range: oldest
      ? { low: oldest, high: range ? range.high : plan.kind === 'tail' ? null : last }
      : range,
    request: gap ? { kind: 'older', from: edge.createdAt } : null,
  };
}

/** Extends the window by newer stored rows; follows the newest once nothing is missing after them. */
export function newerStep(
  db: ChatDb,
  scope: string,
  plan: Plan,
  range: Range | null,
  page: Page,
): Step | null {
  if (range ? range.high === null : plan.kind === 'tail') return null;
  const first = cursorOf(scope, page.rows[0]);
  const last = cursorOf(scope, page.rows[page.rows.length - 1]);
  if (!first || !last) return null;
  const newer = readNewer(db, scope, last, EXTEND_LIMIT);
  const newest = cursorOf(scope, newer.rows[newer.rows.length - 1]);
  const low = range ? range.low : first;
  if (newer.rows.length >= EXTEND_LIMIT && newest) {
    return { range: { low, high: newest }, request: null };
  }
  const gap = newest ? newer.gapAfter : page.gapAfter;
  const edge = newest ?? last;
  // A newer page's span starts one ms after its cursor, so it asks from one ms before the edge
  // row: the edge ms is fetched whole (rows sharing it may have been cut off the last page), and
  // the pages' spans touch and merge instead of leaving that ms outside both.
  return gap
    ? {
        range: newest ? { low, high: newest } : range,
        request: { kind: 'newer', from: edge.createdAt - 1 },
      }
    : { range: { low, high: null }, request: null };
}

/**
 * Rows the live view query asks for: the window's rows and a page of slack, in steps so a
 * growing window re-subscribes rarely, never above RANGE_CAP.
 */
export const liveLimit = (rows: number): number =>
  Math.min(RANGE_CAP, Math.ceil((rows + EXTEND_LIMIT) / LIVE_STEP) * LIVE_STEP);

/** True when the window shows the newest rows, so unsent messages belong at its end. */
export const followsNewest = (plan: Plan, range: Range | null): boolean =>
  range ? range.high === null : plan.kind === 'tail';

/** The ids not in `known`, which remembers them: the messages sent since the last look. */
export function takeNewUnsent(known: Set<string>, ids: readonly string[]): string[] {
  const fresh = ids.filter(id => !known.has(id));
  fresh.forEach(id => known.add(id));
  return fresh;
}

export const isSameRange = (a: Range | null, b: Range | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.low.id === b.low.id &&
    a.high?.id === b.high?.id &&
    a.low.createdAt === b.low.createdAt &&
    a.high?.createdAt === b.high?.createdAt);

/**
 * A thread's rows with its root first. A thread never opened online has no rows of its own, but
 * its root is stored with the channel's rows, so it still opens (offline too) on what is known.
 * The thread's own copy of the root wins once stored. The same array when nothing is added.
 */
export function withThreadRoot(
  db: ChatDb,
  channelId: string,
  threadId: string,
  rows: readonly unknown[],
): readonly unknown[] {
  const found = db.read('SELECT json FROM items WHERE scope=? AND id=? LIMIT 1', [
    `c:${channelId}`,
    threadId,
  ])[0];
  if (!found) return rows;
  const root = JSON.parse(String(found['json'])) as Record<string, unknown>;
  const messageId = root['initialMessageId'];
  if (typeof messageId !== 'string' || !messageId) return rows;
  if (rows.some(r => (r as Record<string, unknown>)['messageId'] === messageId)) return rows;
  // Keyed as a thread row (by its message), so unsent replies and cursors treat it as one.
  return [{ ...root, messageId }, ...rows];
}

type Pending = { messageId: string; timestamp: number };
type PendingKey = 'initialMessageId' | 'messageId';

/**
 * Unsent rows join the stored ones in time order. A stored copy wins (the server's row is the
 * truth); the first of two unsent copies of a message wins; an unsent row older than the
 * window's first row is left out, as it belongs to history the window does not show.
 */
export function withPending<Row extends Record<string, unknown>, P extends Pending>(
  rows: readonly Row[],
  pending: readonly P[],
  key: PendingKey,
  build: (p: P) => Row,
): readonly Row[] {
  if (pending.length === 0) return rows;
  const stored = new Set(rows.map(r => String(r[key] ?? '')));
  const from = Number(rows[0]?.['createdAt'] ?? 0);
  const unsent = new Map<string, P>();
  for (const p of pending) {
    if (!stored.has(p.messageId) && p.timestamp >= from && !unsent.has(p.messageId)) {
      unsent.set(p.messageId, p);
    }
  }
  if (unsent.size === 0) return rows;
  return [...rows, ...[...unsent.values()].map(build)].sort(
    (a, b) => Number(a['createdAt'] ?? 0) - Number(b['createdAt'] ?? 0),
  );
}
