import { useMemo } from 'react';
import type { ActivityClassification } from '@xyne/shared';

import type { ActivityPageInfo } from '@/src/features/activity/domain/activityPaginatedQuery';
import { selectActivitiesForWorkspace } from '@/src/features/activity/domain/activitySelectors';
import type { ActivityLike } from '@/src/features/activity/domain/activityTypes';

import { chatDbFor } from '../chatDb';
import type { ChatDb } from '../db/open';
import { enqueueOp, QUIET } from '../ops/enqueue';
import {
  coversActivity,
  mirrorActivityPage,
  mirrorUnreadActivities,
  pendingActivityReads,
  unreadCountsFor,
  withPendingActivityReads,
} from './activities';
import { warn } from './known';
import { activitiesState, readActivityFeed, readUnreadActivities, type ActivityRow } from './store';
import { useOpsVersion, useOwnerDb, useStoredRead } from './useStored';

type Owner = { userId: string; workspaceId: string };
type Incoming = readonly { readonly id: string; readonly [column: string]: unknown }[];

/** Where the feed writes each page Zero gives it; nothing while another owner's database is open. */
export function storeActivityPage(owner: Owner, rows: Incoming, page: ActivityPageInfo): void {
  if (rows.length === 0) return;
  void chatDbFor(owner)
    ?.then(db => mirrorActivityPage(db, rows, page))
    .catch(warn('activity page write'));
}

type Unread = readonly { id?: string | undefined; workspaceId?: string | null | undefined }[];
const hasId = (row: Unread[number]): row is Incoming[number] => typeof row.id === 'string';

// The answer as stored: the workspace's rows (every caller filters the same way), the same array
// for the same answer so the store sees it was handled already.
let lastIn: { rows: Unread; workspaceId: string; out: Incoming } | null = null;
const forWorkspace = (rows: Unread, workspaceId: string): Incoming => {
  if (lastIn?.rows !== rows || lastIn.workspaceId !== workspaceId) {
    const out = selectActivitiesForWorkspace(rows as readonly ActivityLike[], workspaceId).filter(
      hasId,
    );
    lastIn = { rows, workspaceId, out };
  }
  return lastIn.out;
};

// Live unread sets handed over this run, each new one counted once however many screens hand it.
let liveAnswers = 0;
let lastLive: Unread | null = null;

/** Taken when a reconcile starts; its answer is stored only if no newer live set came since. */
export const unreadAnswersSoFar = (): number => liveAnswers;

/**
 * Where the unread set goes (`isLive`: the server's whole answer; a cached copy only fills). A
 * reconcile passes `startedAt` (`unreadAnswersSoFar` when it started): a live set that came after
 * it is newer, so its answer is dropped (V2's `liveSignatureAtStart`); stored, it would mark read
 * an activity that arrived meanwhile.
 */
export function storeUnreadActivities(
  owner: Owner,
  rows: Unread,
  isLive: boolean,
  startedAt?: number,
): void {
  if (startedAt !== undefined && startedAt !== liveAnswers) return;
  if (isLive && startedAt === undefined && rows !== lastLive) {
    lastLive = rows;
    liveAnswers += 1;
  }
  const answer = forWorkspace(rows, owner.workspaceId);
  void chatDbFor(owner)
    ?.then(db => mirrorUnreadActivities(db, answer, isLive))
    .catch(warn('unread activities write'));
}

export type StoredActivities = {
  /** What feed pages brought, newest first. */
  feed: readonly ActivityRow[];
  /** Every unread activity; null until a live unread set was stored (until then it may be short). */
  unread: readonly ActivityRow[] | null;
};

const NONE: readonly ActivityRow[] = [];
const NO_STATE = { any: false, unreadWhole: false };
const TABLES = ['activities'] as const;

/**
 * The stored activities for the owner, with my pending mark-as-read ops shown; null while off,
 * before the owner's database opens, or while it holds none.
 */
export function useStoredActivities(
  enabled: boolean,
  userId: string | undefined,
  workspaceId: string | null | undefined,
): StoredActivities | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const state = useStoredRead(db, TABLES, activitiesState, NO_STATE);
  const feed = useStoredRead(db, TABLES, readActivityFeed, NONE);
  const unread = useStoredRead(db, TABLES, readUnreadActivities, NONE);
  const ops = useOpsVersion(enabled);
  return useMemo(() => {
    if (!db || !state.any) return null;
    const reads = pendingActivityReads(db);
    return {
      feed: withPendingActivityReads(feed, reads),
      unread: state.unreadWhole
        ? withPendingActivityReads(unread, reads).filter(row => !row.isRead)
        : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
  }, [db, state, feed, unread, ops]);
}

/** Marks one activity read: shown at once (offline too), sent when connected. */
export function markActivityReadLocal(db: ChatDb, activityId: string): void {
  enqueueOp(db, { kind: 'activityRead', activityId }, QUIET);
}

/**
 * Marks read every unread activity of a filter, as `markAsReadByFilter` does, with the drop in
 * each channel's unread count it makes, worked out from the stored unread set. Known gap: the
 * server's mutator has no time bound, so one sent late (offline) also marks read the activities
 * that arrived in between; this phone shows only those up to `timestamp` read.
 */
export function markActivitiesReadLocal(
  db: ChatDb,
  filter: { actorAction?: string; classification?: ActivityClassification },
  timestamp: number,
): void {
  const op = { kind: 'activitiesRead' as const, ...filter, timestamp, counts: {} };
  const unread = withPendingActivityReads(readUnreadActivities(db), pendingActivityReads(db));
  enqueueOp(db, { ...op, counts: unreadCountsFor(unread, op) }, QUIET);
}

/**
 * Marks my missed calls read, as `markMissedCallsAsRead` does (the Calls tab, each time it shows).
 * Nothing is queued while the stored unread set is whole and holds no unread missed call.
 */
export function markMissedCallsReadLocal(db: ChatDb, timestamp: number): void {
  const op = { kind: 'missedCallsRead' as const, timestamp };
  const unread = withPendingActivityReads(readUnreadActivities(db), pendingActivityReads(db));
  const none = !unread.some(row => !row.isRead && coversActivity(row, op));
  if (none && activitiesState(db).unreadWhole) return;
  enqueueOp(db, op, QUIET);
}
