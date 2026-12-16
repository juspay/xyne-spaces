import { resolveUnreadOpenOutcome } from '@/src/features/chat/v2/components/chat/chat-list-policy';
import type { NotificationOpenLanding } from '@/src/observability/logging/notification/notificationOpen';

import type { LandingTarget } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import { newestMessageAt } from '../model/unreadLanding';
import { landingIndex } from '../list/landing';
import { elapsedMs, type OpenCycle } from './openCycle';
import { summarizeOpenTrace, type OpenTrace } from './openTrace';

export type UnreadOutcomeTrigger = 'scroll' | 'reveal' | 'leave' | 'background';

/**
 * A notification landing with no message to highlight: the unread divider, or the newest
 * message when the named one never arrived (V2's `unread_divider` and `tail_fallback`).
 * A notification that names no message and has nothing unread lands nowhere special.
 */
export const notificationLandingFor = (
  cycle: OpenCycle,
  target: LandingTarget,
): NotificationOpenLanding | null => {
  if (!cycle.isNotification || cycle.threadId !== undefined) return null;
  if (target.kind === 'unread') return 'unread_divider';
  return target.kind === 'tail' && (cycle.namesMessage || cycle.isUnreadOpen)
    ? 'tail_fallback'
    : null;
};

/** The skeleton went up; once per landing, however often the list mounts meanwhile. */
export const reportSkeletonShown = (cycle: OpenCycle, identityKey: string): void => {
  if (cycle.skeletonFor === identityKey) return;
  if (cycle.skeletonFor !== null) reportAbandoned(cycle, cycle.skeletonFor);
  cycle.skeletonFor = identityKey;
  cycle.sink.skeletonShown({
    channelId: cycle.channelId,
    identityKey,
    surface: cycle.threadId === undefined ? 'channel' : 'thread',
    isNotification: cycle.isNotification,
  });
};

/** The skeleton is gone for this landing: the list, or the error that replaced it. */
export const reportRevealed = (
  cycle: OpenCycle,
  identityKey: string,
  target: LandingTarget | null,
  rows: readonly ChatRow[],
): void => {
  if (target) cycle.landedKind = target.kind;
  // The list that showed the skeleton may have been replaced by one with another key.
  const shownFor = cycle.skeletonFor ?? identityKey;
  cycle.skeletonFor = null;
  const highlight =
    target?.kind === 'anchor' && landingIndex(rows, target) !== null
      ? { messageId: target.messageId }
      : null;
  cycle.sink.revealed({
    channelId: cycle.channelId,
    identityKey: shownFor,
    surface: cycle.threadId === undefined ? 'channel' : 'thread',
    highlight,
    landing: target ? notificationLandingFor(cycle, target) : null,
  });
};

/** A landing replaced by another before its skeleton was revealed. */
export const reportAbandoned = (cycle: OpenCycle, identityKey: string): void => {
  cycle.skeletonFor = null;
  cycle.sink.abandoned({
    identityKey,
    surface: cycle.threadId === undefined ? 'channel' : 'thread',
  });
};

export type UnreadView = {
  rows: readonly ChatRow[];
  wasDividerSeen: boolean;
  loadError: boolean;
  /** Where an unseen divider sat: negative is above the viewport. */
  unseenDivider?: { topPx: number; viewportPx: number };
};

/**
 * An unread open reports one outcome: as soon as the divider is on screen, or why it never was
 * when the user leaves the chat or the app (V2's `unread_open_outcome`).
 */
export const reportUnreadOutcome = (
  cycle: OpenCycle,
  trigger: UnreadOutcomeTrigger,
  view: UnreadView,
): void => {
  if (!cycle.isUnreadOpen || cycle.didLogUnreadOutcome) return;
  if (!view.wasDividerSeen && (trigger === 'scroll' || trigger === 'reveal')) return;
  cycle.didLogUnreadOutcome = true;
  const { lastViewedAt, lastActivityAt } = cycle.unread;
  const outcome = resolveUnreadOpenOutcome({
    wasDividerSeen: view.wasDividerSeen,
    hasDivider: view.rows.some(row => row.type === 'unread-divider'),
    hasNewMessages: newestMessageAt(view.rows) > (lastViewedAt ?? 0),
    hasLoadedLatest:
      cycle.isLive ||
      (lastActivityAt !== undefined && newestMessageAt(view.rows) >= lastActivityAt),
  });
  cycle.sink.timing(
    outcome === 'divider_shown' || outcome === 'no_new_messages' ? 'info' : 'warn',
    {
      milestone: 'unread_open_outcome',
      outcome,
      trigger,
      cycleId: cycle.cycleId,
      channelId: cycle.channelId,
      unreadCount: cycle.unread.count,
      lastViewedAt,
      lastActivityAt,
      scrollMode: cycle.landedKind,
      landedAfterHold: cycle.landedAfterHold,
      loadError: view.loadError,
      openPhase: cycle.isLive ? 'liveFresh' : 'liveHydrating',
      rows: view.rows.length,
      ...(view.unseenDivider
        ? {
            dividerTopPx: Math.round(view.unseenDivider.topPx),
            viewportPx: Math.round(view.unseenDivider.viewportPx),
          }
        : {}),
      openLatencyMs: elapsedMs(cycle),
    },
  );
};

/** A sampled trace of an open that failed: the answer to "why was this blank?". */
export const reportFailedOpen = (cycle: OpenCycle, trace: OpenTrace): void => {
  if (!trace.sampled) return;
  cycle.sink.timing('warn', {
    milestone: 'open_failed',
    cycleId: cycle.cycleId,
    channelId: cycle.channelId,
    trace: summarizeOpenTrace(trace),
    openLatencyMs: elapsedMs(cycle),
  });
};
