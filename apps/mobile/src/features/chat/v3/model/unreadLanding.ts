import {
  resolveUnreadPlacement,
  type ChatUnreadPlacement,
} from '@/src/features/chat/unread/unreadPlacement';

import type { ChatRow } from './chatRow.types';

// How long after the hold a divider that arrives late may still move the open. A reconnect
// minutes later must not jump a chat the user is reading.
export const UNREAD_LATE_DIVIDER_WINDOW_MS = 5_000;

/**
 * Rows of one window have no gap between them (a read never crosses one), so stored rows on
 * both sides of the boundary fix where the divider goes. Nothing older than the window also
 * counts as a side: the chat starts there.
 */
export const hasBoundaryCoverage = (
  rows: readonly { createdAt?: number }[],
  boundaryAt: number,
  hasReachedStart: boolean,
): boolean => {
  let before = false;
  let after = false;
  for (const row of rows) {
    if ((row.createdAt ?? 0) > boundaryAt) {
      after = true;
    } else {
      before = true;
    }
  }
  return after && (before || hasReachedStart);
};

// Own rows (unsent ones too, stamped with the clock) do not show what others sent since.
export const newestMessageAt = (rows: readonly ChatRow[]): number => {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.type === 'message' && row.model.rowKind !== 'CURRENT_USER') {
      return row.model.createdAt;
    }
  }
  return 0;
};

export type UnreadPlacementInput = {
  rows: readonly ChatRow[];
  conversations: readonly { createdAt?: number }[];
  boundaryAt: number;
  lastActivityAt: number | undefined;
  hasReachedStart: boolean;
  isInitialLoadComplete: boolean;
  isLive: boolean;
  hasInitialLoadError: boolean;
  hasHoldExpired: boolean;
};

/**
 * Whether an unread open still waits for a late divider: null until its placement is decided;
 * then true only if the decision was just the hold running out (the rows could still bring a
 * divider), and false for good once the open settles without one or the late window closes.
 */
export const nextLateWait = (
  wait: boolean | null,
  step: {
    isPending: boolean;
    placement: ChatUnreadPlacement;
    withoutHold: ChatUnreadPlacement;
    isLateClosed: boolean;
  },
): boolean | null => {
  if (wait === null) {
    return step.isPending && step.placement !== 'pending'
      ? step.placement === 'none' && step.withoutHold === 'pending'
      : null;
  }
  return wait && !step.isLateClosed && step.withoutHold !== 'none';
};

/** Divider or newest for an unread open, from what SQLite holds and sync has answered. */
export const unreadPlacementOf = (input: UnreadPlacementInput): ChatUnreadPlacement =>
  resolveUnreadPlacement({
    shouldAnchorToUnreadBoundary: true,
    isInitialLoadComplete: input.isInitialLoadComplete,
    isLiveFresh: input.isLive,
    hasDivider: input.rows.some(row => row.type === 'unread-divider'),
    hasBoundaryCoverage: hasBoundaryCoverage(
      input.conversations,
      input.boundaryAt,
      input.hasReachedStart,
    ),
    isCacheCurrent:
      input.lastActivityAt !== undefined && newestMessageAt(input.rows) >= input.lastActivityAt,
    hasInitialLoadError: input.hasInitialLoadError,
    hasHoldExpired: input.hasHoldExpired,
  });
