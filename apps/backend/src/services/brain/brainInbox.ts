/**
 * The brain inbox (brain-ingest-flow.md, step B): sources waiting for the person's next "Build all".
 * Items pile up with no timer; the person decides when to build (decided 2026-12-16).
 */
import type { BrainInboxItem } from '@prisma/client';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';

export type InboxKind = 'file' | 'call';
/** `gave-up`: failed MAX_ATTEMPTS times; not claimed again until the person clicks Try again on the card (retryGivenUp). */
export type InboxStatus = 'pending' | 'building' | 'done' | 'failed' | 'gave-up';

/** How many times an item is built before it is given up on (decided 2026-12-21, R-6). */
export const MAX_ATTEMPTS = 3;

export interface NewInboxItem {
  workspaceId: string;
  ownerUserId: string;
  kind: InboxKind;
  fileId?: string;
  versionNumber?: number;
  sourceId?: string;
  callId?: string;
}

const keyOf = (i: NewInboxItem): string => (i.kind === 'call' ? `call:${i.callId}` : `file:${i.sourceId}`);

/** Listeners told when a person's pending items change (the Build card updates from this). */
type InboxListener = (ownerUserId: string, workspaceId: string) => Promise<void>;
const listeners: InboxListener[] = [];
export function onInboxChanged(fn: InboxListener): void {
  listeners.push(fn);
}
/** Tell the listeners (the brain card) that a person's inbox changed. */
export async function notifyInboxChanged(ownerUserId: string, workspaceId: string): Promise<void> {
  for (const fn of listeners) {
    await fn(ownerUserId, workspaceId).catch((err) =>
      logger.warn('[brain] inbox listener failed', { ownerUserId, error: err instanceof Error ? err.message : String(err) }),
    );
  }
}

/** Add an item; a repeat for the same file version or call is a no-op. Returns whether it was new. */
export async function addInboxItem(item: NewInboxItem): Promise<boolean> {
  const itemKey = keyOf(item);
  const existing = await db.brainInboxItem.findUnique({
    where: { ownerUserId_itemKey: { ownerUserId: item.ownerUserId, itemKey } },
    select: { id: true },
  });
  if (existing) return false;
  try {
    await db.brainInboxItem.create({
      data: {
        workspaceId: item.workspaceId,
        ownerUserId: item.ownerUserId,
        itemKey,
        kind: item.kind,
        fileId: item.fileId ?? null,
        versionNumber: item.versionNumber ?? null,
        sourceId: item.sourceId ?? null,
        callId: item.callId ?? null,
      },
    });
  } catch (err) {
    // Two jobs adding the same item at once: the unique key keeps one.
    if ((err as { code?: string }).code === 'P2002') return false;
    throw err;
  }
  await notifyInboxChanged(item.ownerUserId, item.workspaceId);
  return true;
}

/** Remove a file's items (the person deleted the source before building it). */
export async function removeFileFromInbox(ownerUserId: string, sourceIds: string[]): Promise<void> {
  if (!sourceIds.length) return;
  const itemKeys = sourceIds.map((sourceId) => `file:${sourceId}`);
  const { count } = await db.brainInboxItem.deleteMany({
    where: { ownerUserId, itemKey: { in: itemKeys }, status: { in: ['pending', 'failed', 'gave-up'] } },
  });
  if (count === 0) return;

  // The card changes: find the workspace from any of the person's other items.
  const other = await db.brainInboxItem.findFirst({ where: { ownerUserId }, select: { workspaceId: true } });
  if (other) await notifyInboxChanged(ownerUserId, other.workspaceId);
}

/** Try again on the card: the items given up on wait for the next Build all, with all their tries back. Returns how many. */
export async function retryGivenUp(ownerUserId: string, workspaceId: string): Promise<number> {
  const { count } = await db.brainInboxItem.updateMany({
    where: { ownerUserId, workspaceId, status: 'gave-up' },
    data: { status: 'pending', attempts: 0, error: null },
  });
  // Also when there were none: the card that offered it was out of date.
  await notifyInboxChanged(ownerUserId, workspaceId);
  return count;
}

/** The most items one build batch takes; one Build all click builds one batch. */
export const BUILD_BATCH_SIZE = 6;

/** The order a batch is claimed in: new items first, so items that keep failing never block them. */
const CLAIM_ORDER = ['pending', 'failed', 'building'] as const;

/**
 * Claim the next batch for a build run: up to BUILD_BATCH_SIZE items, `pending` first, then `failed`,
 * then orphaned `building` ones, oldest first within each. `gave-up` items are never claimed.
 * Call it holding the build lock.
 */
export async function claimPending(ownerUserId: string, workspaceId: string, runId: string) {
  // `building` too: this is called only while holding the build lock, so a `building` item
  // belongs to an earlier build that died before finishing.
  const items: BrainInboxItem[] = [];
  for (const status of CLAIM_ORDER) {
    const left = BUILD_BATCH_SIZE - items.length;
    if (left <= 0) break;
    items.push(
      ...(await db.brainInboxItem.findMany({
        where: { ownerUserId, workspaceId, status },
        orderBy: { createdAt: 'asc' },
        take: left,
      })),
    );
  }
  if (!items.length) return [];
  await db.brainInboxItem.updateMany({
    where: { id: { in: items.map((i) => i.id) } },
    data: { status: 'building', runId, attempts: { increment: 1 }, error: null },
  });
  return items;
}

/**
 * How many items are still waiting to be built for the first time (status `pending`).
 * Failed items are left out on purpose: they wait for the next Build all, so a run that keeps
 * failing on them does not loop.
 */
export async function countNotYetBuilt(ownerUserId: string, workspaceId: string): Promise<number> {
  return db.brainInboxItem.count({
    where: { ownerUserId, workspaceId, status: 'pending' },
  });
}

/**
 * Mark one item of a running batch done or failed, as the agent finishes it (failed for the
 * MAX_ATTEMPTS-th time: `gave-up`). False when the item is not a `building` item of that batch.
 */
export async function finishItem(
  ownerUserId: string,
  runId: string,
  itemId: string,
  ok: boolean,
  error?: string,
): Promise<boolean> {
  const item = await db.brainInboxItem.findFirst({
    where: { id: itemId, ownerUserId, runId, status: 'building' },
    select: { id: true, ownerUserId: true, workspaceId: true, attempts: true },
  });
  if (!item) return false;

  // Conditional, like finishRun: a new build may have claimed it again since it was read.
  const { count } = await db.brainInboxItem.updateMany({
    where: { id: item.id, ownerUserId, runId, status: 'building' },
    data: ok
      ? { status: 'done', error: null }
      : { status: failedStatus(item.attempts), error: (error ?? 'build failed').slice(0, 500) },
  });
  if (count === 0) return false;
  await notifyInboxChanged(item.ownerUserId, item.workspaceId);
  return true;
}

/** A failed item's status: `failed` (back to the next Build all), or `gave-up` after MAX_ATTEMPTS tries. */
function failedStatus(attempts: number): 'failed' | 'gave-up' {
  return attempts >= MAX_ATTEMPTS ? 'gave-up' : 'failed';
}

/**
 * Mark a run's items done or failed (failed ones go back to the next Build all, unless they have
 * failed MAX_ATTEMPTS times: then `gave-up`). When the person stopped the run, its unfinished items go
 * back without this try counting: they didn't fail.
 */
export async function finishRun(
  ownerUserId: string,
  runId: string,
  outcome: { ok: boolean; error?: string; doneIds?: string[]; stoppedByPerson?: boolean },
): Promise<void> {
  // Only the owner's items still `building`: items the agent already marked one by one keep their result.
  const items = await db.brainInboxItem.findMany({
    where: { ownerUserId, runId, status: 'building' },
    select: { id: true, ownerUserId: true, workspaceId: true },
  });
  if (items.length === 0) return;

  // A successful batch built all of them; a failed one only those it names.
  const doneIds = new Set(outcome.ok ? items.map((item) => item.id) : (outcome.doneIds ?? []));
  const failedIds = items.filter((item) => !doneIds.has(item.id)).map((item) => item.id);

  // Each update re-checks that the item is still `building` in this run: a new build may have claimed
  // it again since it was read (the stopped-build sweep runs while people click Build all).
  const stillInThisRun = { ownerUserId, runId, status: 'building' };
  if (doneIds.size > 0) {
    await db.brainInboxItem.updateMany({ where: { id: { in: [...doneIds] }, ...stillInThisRun }, data: { status: 'done' } });
  }
  if (failedIds.length > 0) {
    const error = (outcome.error ?? 'build failed').slice(0, 500);
    if (outcome.stoppedByPerson) {
      // claimPending counted this try when it claimed them.
      await db.brainInboxItem.updateMany({
        where: { id: { in: failedIds }, ...stillInThisRun },
        data: { status: 'failed', error, attempts: { decrement: 1 } },
      });
    } else {
      // Items that failed their MAX_ATTEMPTS-th try give up; the rest go back to the next Build all.
      await db.brainInboxItem.updateMany({
        where: { id: { in: failedIds }, ...stillInThisRun, attempts: { gte: MAX_ATTEMPTS } },
        data: { status: 'gave-up', error },
      });
      await db.brainInboxItem.updateMany({
        where: { id: { in: failedIds }, ...stillInThisRun, attempts: { lt: MAX_ATTEMPTS } },
        data: { status: 'failed', error },
      });
    }
  }

  await notifyInboxChanged(ownerUserId, items[0]!.workspaceId);
}
