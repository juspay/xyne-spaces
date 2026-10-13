import type { ChatDb } from './db/open';
import {
  readAround,
  readLatest,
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

/** Where an open starts: the newest rows, or the rows around a time. */
export type Plan = { kind: 'tail' } | { kind: 'around'; at: number };
/** Rows loaded so far, after the user scrolled: from `low` to `high` (null follows the newest). */
export type Range = { low: Cursor; high: Cursor | null };
/** `refresh` is the cursor whose stored page should be re-fetched, as the rows just read are shown. */
export type Step = { range: Range | null; request: SyncRequest | null; refresh: number | null };

export const TAIL: Plan = { kind: 'tail' };

const isThread = (scope: string): boolean => scope.startsWith('t:');

export function cursorOf(scope: string, row: unknown): Cursor | null {
  const r = (row ?? {}) as Record<string, unknown>;
  const id = r[isThread(scope) ? 'messageId' : 'conversationId'];
  return typeof id === 'string' && typeof r['createdAt'] === 'number'
    ? { createdAt: r['createdAt'], id }
    : null;
}

/** A named message or the unread boundary opens around it, if stored rows reach it; else the tail. */
export function planFor(
  db: ChatDb,
  scope: string,
  input: { anchorAt: number; boundaryAt?: number | undefined },
): Plan {
  if (isThread(scope)) return TAIL;
  if (input.anchorAt > 0) return { kind: 'around', at: input.anchorAt };
  const at = input.boundaryAt;
  return at && readAround(db, scope, at, INITIAL_LIMIT).rows.length > 0
    ? { kind: 'around', at }
    : TAIL;
}

export function readWindow(db: ChatDb, scope: string, plan: Plan, range: Range | null): Page {
  if (range) return readRange(db, scope, range.low, range.high, RANGE_CAP);
  if (plan.kind === 'around') return readAround(db, scope, plan.at, INITIAL_LIMIT);
  return readLatest(db, scope, isThread(scope) ? THREAD_LIMIT : INITIAL_LIMIT);
}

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
    refresh: oldest ? first.createdAt : null,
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
    return { range: { low, high: newest }, request: null, refresh: newest.createdAt };
  }
  const gap = newest ? newer.gapAfter : page.gapAfter;
  const edge = newest ?? last;
  return gap
    ? {
        range: newest ? { low, high: newest } : range,
        request: { kind: 'newer', from: edge.createdAt },
        refresh: newest ? newest.createdAt : null,
      }
    : { range: { low, high: null }, request: null, refresh: newest ? newest.createdAt : null };
}

/** An around open shows stored rows right away; their page is re-fetched from the newest of them. */
export function initialRefresh(
  scope: string,
  plan: Plan,
  range: Range | null,
  page: Page,
): number | null {
  if (plan.kind !== 'around' || range) return null;
  return cursorOf(scope, page.rows[page.rows.length - 1])?.createdAt ?? null;
}

/** True when the window shows the newest rows, so unsent messages belong at its end. */
export const followsNewest = (plan: Plan, range: Range | null): boolean =>
  range ? range.high === null : plan.kind === 'tail';

export const isSameRange = (a: Range | null, b: Range | null): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.low.id === b.low.id &&
    a.high?.id === b.high?.id &&
    a.low.createdAt === b.low.createdAt &&
    a.high?.createdAt === b.high?.createdAt);

type Pending = { messageId: string; timestamp: number };
type PendingKey = 'initialMessageId' | 'messageId';

/** Unsent rows go after the stored ones, replacing a stored copy of the same message. */
export function withPending<Row extends Record<string, unknown>, P extends Pending>(
  rows: readonly Row[],
  pending: readonly P[],
  key: PendingKey,
  build: (p: P) => Row,
): readonly Row[] {
  if (pending.length === 0) return rows;
  const ids = new Set(pending.map(p => p.messageId));
  const kept = rows.filter(r => !ids.has(String(r[key] ?? '')));
  return [...kept, ...[...pending].sort((a, b) => a.timestamp - b.timestamp).map(build)];
}

export const CONFIRM_MS = 15_000;
type Sent = Pending & { mutatorFired: boolean; mutatorAppError: boolean };
/** Sent messages that left the pending list, kept (with `since`) until their stored row exists. */
export type Held<P> = Map<string, { item: P; since: number | null }>;

/**
 * A message that was sent without an app error stays shown after it leaves the pending list,
 * until its stored row exists or CONFIRM_MS pass. Deleted failed sends are dropped.
 */
export function holdSent<P extends Sent>(
  prev: Held<P>,
  current: readonly P[],
  isStored: (p: P) => boolean,
  now: number,
): { held: Held<P>; confirming: P[] } {
  const held: Held<P> = new Map(current.map(p => [p.messageId, { item: p, since: null }]));
  const confirming: P[] = [];
  for (const [id, { item, since }] of prev) {
    if (held.has(id)) continue;
    const sentOk = item.mutatorFired && !item.mutatorAppError;
    const start = since ?? now;
    if (!sentOk || now - start >= CONFIRM_MS || isStored(item)) continue;
    held.set(id, { item, since: start });
    confirming.push(item);
  }
  return { held, confirming };
}
