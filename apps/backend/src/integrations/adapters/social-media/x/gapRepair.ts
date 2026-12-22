/**
 * X gap repair.
 *
 * The activity stream cannot replay missed events on self-serve plans, so each time it reconnects
 * it reports the stretch it was down (a "gap"). Each account has a queue of gaps, polled one at a
 * time and at least 2 minutes apart: a poll reads X for exactly that stretch and hands what it
 * finds to the account's ingest queue, so writes stay one at a time (a message both streamed and
 * polled is skipped the second time). A gap is polled at the earliest 15 s after it ended, so X's
 * read API has caught up. Poll parts that errored are read again with growing delays until the gap
 * is a day old. A message that fails to ingest is logged, not retried (see streamWorker ingestOne).
 *
 * Bookkeeping, nothing more:
 * - the gaps still unrepaired per account, so the stream never saves the cursor past one
 *   (`unrepairedFrom`); gap repair itself never moves the cursor;
 * - a flag while a repair is polling, so a manual fetch of that account does not read the same
 *   data at the same time (see repairFlag.ts).
 */
import type { DbExternalSource } from '@/database/db';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { isXCreditsDepleted, XApiError } from './client';
import { xPollWindow } from './flow';
import { X_POLL_PARTS, xPoller, type XPollPart } from './poller';
import { redisRepairFlag, type XRepairFlag } from './repairFlag';
import type { XInboundItem } from './types';

const TAG = '[XGapRepair]';

/**
 * A stretch the stream may have missed: from its last healthy moment to when it reconnected.
 * `since` undefined is the catch-up after a worker start: read from the source's saved cursor.
 */
export interface XGap {
  since: Date | undefined;
  until: Date;
}

export type XEnqueueResult = 'ingested' | 'failed' | 'stopped';
/** Puts an item into the stream's ingest queue; resolves once it was processed. */
export type XEnqueue = (sourceId: string, item: XInboundItem) => Promise<XEnqueueResult>;

/**
 * Read this much before the gap: X delivers events a few seconds after they happen. Also the pause
 * between an account's polls, so many gaps cannot use up X's limits (DMs: 15 reads / 15 min).
 */
export const GAP_START_MARGIN_MS = 2 * 60_000;
/**
 * Read this much after it (clock differences and connection setup, seconds at most), and do not
 * poll before then: X's read API may list a message a little after the stream had it.
 */
export const GAP_END_MARGIN_MS = 15_000;

const RETRY_DELAYS_MS = [2, 5, 15, 60].map((m) => m * 60_000);
/** Out of credits (nothing works until the customer tops up), and the longest X-requested wait we follow. */
const MAX_RETRY_DELAY_MS = 60 * 60_000;
/** A gap still failing a day later is given up (logged with its span for a manual fetch). */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

/** What is left to do for a gap. */
export interface XRepairWork {
  readonly gap: XGap;
  /** Still to be read from X. */
  parts: readonly XPollPart[];
  /** XChat conversations already read for this gap: a retry continues after them (see XPoller.chats). */
  readonly chatsRead: Set<string>;
}

/** One attempt at a gap: done, nothing left to do, or retry these parts. */
export type XRepairOutcome = 'repaired' | 'abandoned' | { retry: readonly XPollPart[]; error: unknown };
export type XRepairAttempt = (sourceId: string, work: XRepairWork, enqueue: XEnqueue) => Promise<XRepairOutcome>;

/** One gap to repair. */
interface RepairTask extends XRepairWork {
  attempt: number;
  readonly enqueue: XEnqueue;
  /** The stream that owns the ingest queue stopped: its successor catches up from the cursor. */
  readonly isStopped: () => boolean;
}

interface AccountRepairs {
  /** Ready to run, in order. */
  readonly queue: RepairTask[];
  /** Everything not finished: queued, running, or waiting to be retried. */
  readonly open: Set<RepairTask>;
  running: boolean;
}

/**
 * Whether `task` can join `queued` without reading anything neither asked for: `queued` covers it
 * already, or both read the same parts over poll windows that touch. A catch-up starts at the
 * cursor: it only joins another one.
 */
function canJoin(queued: RepairTask, task: RepairTask): boolean {
  if (!task.parts.every((part) => queued.parts.includes(part))) return false;
  const [q, t] = [queued.gap, task.gap];
  if (!q.since || !t.since) return !q.since && !t.since;
  if (q.since <= t.since && t.until <= q.until) return true;
  const margins = GAP_START_MARGIN_MS + GAP_END_MARGIN_MS;
  return (
    queued.parts.length === task.parts.length &&
    t.since.getTime() - margins <= q.until.getTime() &&
    q.since.getTime() - margins <= t.until.getTime()
  );
}

export class XGapRepairer {
  private readonly accounts = new Map<string, AccountRepairs>();

  constructor(
    private readonly attempt: XRepairAttempt,
    private readonly flag: XRepairFlag = redisRepairFlag,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms).unref?.()),
  ) {}

  /** Queues a gap; the account's queue repairs it (retrying as needed) in the background. */
  repair(
    sourceId: string,
    gap: XGap,
    enqueue: XEnqueue,
    isStopped: () => boolean = () => false,
  ): void {
    const account = this.accounts.get(sourceId) ?? { queue: [], open: new Set<RepairTask>(), running: false };
    this.accounts.set(sourceId, account);
    this.add(sourceId, account, {
      gap: { ...gap },
      parts: X_POLL_PARTS,
      chatsRead: new Set(),
      attempt: 1,
      enqueue,
      isStopped,
    });
  }

  private add(sourceId: string, account: AccountRepairs, task: RepairTask): void {
    const queued = account.queue.find((q) => !q.isStopped() && canJoin(q, task));
    if (queued) {
      // E.g. a flapping stream: its gaps are back to back, so they become one.
      const { gap } = queued;
      if (gap.since && task.gap.since && task.gap.since < gap.since) {
        gap.since = task.gap.since;
        queued.chatsRead.clear();
      }
      if (task.gap.until > gap.until) {
        gap.until = task.gap.until;
        queued.chatsRead.clear(); // read for the shorter window only
      }
      account.open.delete(task);
    } else {
      account.queue.push(task);
      account.open.add(task);
    }
    if (!account.running) void this.run(sourceId, account);
  }

  /** Works through the account's queue: one poll at a time, GAP_START_MARGIN_MS apart. */
  private async run(sourceId: string, account: AccountRepairs): Promise<void> {
    account.running = true;
    for (let task = account.queue.shift(); task; task = account.queue.shift()) {
      const tooEarly = task.gap.until.getTime() + GAP_END_MARGIN_MS - this.now();
      if (tooEarly > 0) await this.sleep(tooEarly);
      if (task.isStopped()) {
        account.open.delete(task);
        continue;
      }
      const outcome = await this.poll(sourceId, task);
      if (typeof outcome === 'string' || !this.retryLater(sourceId, account, task, outcome)) account.open.delete(task);
      await this.sleep(GAP_START_MARGIN_MS);
    }
    account.running = false;
    if (account.open.size === 0) this.accounts.delete(sourceId);
  }

  /** Puts the task back in the queue after a delay; false when the gap is given up instead. */
  private retryLater(
    sourceId: string,
    account: AccountRepairs,
    task: RepairTask,
    { retry, error }: Exclude<XRepairOutcome, string>,
  ): boolean {
    const { gap } = task;
    const span = { since: gap.since?.toISOString() ?? 'cursor', until: gap.until.toISOString() };
    if (this.now() - gap.until.getTime() > GIVE_UP_AFTER_MS) {
      logger.error(`${TAG} Gave up on a gap after a day of failures; recover it with a manual fetch of this span`, {
        sourceId,
        ...span,
        parts: retry,
        error: String(error),
      });
      return false;
    }
    const backoff = isXCreditsDepleted(error)
      ? MAX_RETRY_DELAY_MS
      : RETRY_DELAYS_MS[Math.min(task.attempt - 1, RETRY_DELAYS_MS.length - 1)];
    const asked = error instanceof XApiError ? (error.retryAfterMs ?? 0) : 0;
    const delay = Math.max(backoff, Math.min(asked, MAX_RETRY_DELAY_MS));
    logger.warn(`${TAG} Gap repair failed; will retry`, {
      sourceId,
      ...span,
      parts: retry,
      attempt: task.attempt,
      retryInMs: delay,
      error: String(error),
    });
    task.parts = retry; // only what failed: the rest is already in
    task.attempt += 1;
    void this.sleep(delay).then(() => this.add(sourceId, account, task));
    return true;
  }

  /**
   * Earliest time not yet repaired for an account, which the cursor must not pass: 'catch-up' while
   * a catch-up is pending (leave the cursor as it is), undefined when nothing is.
   */
  unrepairedFrom(sourceId: string): Date | 'catch-up' | undefined {
    const gaps = [...(this.accounts.get(sourceId)?.open ?? [])].map((task) => task.gap);
    if (gaps.some((g) => !g.since)) return 'catch-up';
    const starts = gaps.map((g) => g.since!.getTime() - GAP_START_MARGIN_MS);
    return starts.length ? new Date(Math.min(...starts)) : undefined;
  }

  /** One attempt, with the manual-fetch flag set. An unexpected throw (e.g. the database) is retried. */
  private async poll(sourceId: string, task: RepairTask): Promise<XRepairOutcome> {
    await this.flag
      .set(sourceId)
      .catch((error: unknown) => logger.warn(`${TAG} Could not set repair flag`, { sourceId, error: String(error) }));
    try {
      return await this.attempt(sourceId, task, task.enqueue);
    } catch (error) {
      return { retry: task.parts, error };
    } finally {
      await this.flag
        .clear(sourceId)
        .catch((error: unknown) => logger.warn(`${TAG} Could not clear repair flag`, { sourceId, error: String(error) }));
    }
  }
}

/**
 * One attempt at a gap: polls `parts` for the gap's own span plus the margins (after `until` the
 * live stream is reading, so even a late attempt reads only what was missed; a catch-up starts at
 * the source's cursor, at most 7 days back) and queues what it finds. Parts that failed come back
 * for a retry.
 */
export async function repairSourceGap(
  sourceId: string,
  { gap, parts, chatsRead }: XRepairWork,
  enqueue: XEnqueue,
): Promise<XRepairOutcome> {
  const source = (await db.externalSource.findUnique({ where: { id: sourceId } })) as DbExternalSource | null;
  if (!source?.isActive) return 'abandoned';

  const window = {
    start: gap.since ? new Date(gap.since.getTime() - GAP_START_MARGIN_MS) : xPollWindow(source, undefined).start,
    end: new Date(gap.until.getTime() + GAP_END_MARGIN_MS),
  };
  const polled = await xPoller.poll(source, window, parts, chatsRead); // throws if every part failed: all are retried
  const results = await Promise.all(polled.items.map((item) => enqueue(sourceId, item)));
  // The stream that owns the queue stopped (e.g. lost its lease): its successor catches up.
  if (results.includes('stopped')) return 'abandoned';

  const failedParts = polled.failedParts ?? [];
  logger.info(`${TAG} Gap polled`, {
    sourceId,
    since: gap.since?.toISOString() ?? 'cursor',
    until: gap.until.toISOString(),
    parts,
    polled: polled.items.length,
    failedToIngest: results.filter((r) => r === 'failed').length,
    failedParts,
  });
  if (polled.capped) {
    // A per-run cap was hit (very busy account, or a long catch-up). Retrying would hit it again,
    // so that part counts as done: alert on this, the span's oldest messages may be missing.
    logger.error(`${TAG} x_gap_not_fully_read`, {
      sourceId,
      start: window.start.toISOString(),
      end: window.end.toISOString(),
    });
  }
  return failedParts.length ? { retry: failedParts, error: polled.error } : 'repaired';
}

export const xGapRepairer = new XGapRepairer(repairSourceGap);
