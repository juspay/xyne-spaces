import { useEffect, useRef, useState } from 'react';

import {
  UNREAD_OPEN_MAX_HOLD_MS,
  type ChatUnreadPlacement,
} from '@/src/features/chat/unread/unreadPlacement';

import type { ConversationWindow } from '../data/conversationWindow';
import type { OpenIntent } from '../intent/openIntent.types';
import type { LandingTarget, OpenState } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import { openCycleFor } from '../observability/openCycle';
import {
  nextLateWait,
  UNREAD_LATE_DIVIDER_WINDOW_MS,
  unreadPlacementOf,
} from '../model/unreadLanding';

/**
 * Where an unread open lands: the New messages divider or the newest message. The machine takes
 * the first decision and freezes it. A hold that ran out before sync answered can still be
 * wrong: if the rows later bring a divider, `lateDivider` asks the list to move to it once.
 */
export const useUnreadPlacement = ({
  intent,
  target,
  status,
  rows,
  window,
}: {
  intent: OpenIntent;
  target: LandingTarget;
  status: OpenState['status'];
  rows: readonly ChatRow[];
  window: ConversationWindow;
}): { placement: ChatUnreadPlacement; lateDivider: boolean } => {
  // Each pass through `resolving` (the first, and every Try again) is a fresh open: a new hold.
  const attempt = useRef({ count: 0, status });
  if (status === 'resolving' && attempt.current.status !== 'resolving') {
    attempt.current.count += 1;
  }
  attempt.current.status = status;
  const key = `${intent.intentKey}:${attempt.current.count}`;
  const isPending = target.kind === 'unread' && target.placement === 'pending';
  const [holdExpiredKey, setHoldExpiredKey] = useState<string | null>(null);
  useEffect(() => {
    if (!isPending) return;
    const timer = setTimeout(() => setHoldExpiredKey(key), UNREAD_OPEN_MAX_HOLD_MS);
    return (): void => clearTimeout(timer);
  }, [isPending, key]);

  const [lateClosedKey, setLateClosedKey] = useState<string | null>(null);
  const hasHoldExpired = holdExpiredKey === key;
  useEffect(() => {
    if (!hasHoldExpired) return;
    const timer = setTimeout(() => setLateClosedKey(key), UNREAD_LATE_DIVIDER_WINDOW_MS);
    return (): void => clearTimeout(timer);
  }, [hasHoldExpired, key]);

  // Per open: whether the decision the machine took was only the hold running out.
  // Kept in a ref set during render: it must be current in the same render that decides.
  const lateWait = useRef<{ key: string; wait: boolean | null }>({ key, wait: null });
  if (lateWait.current.key !== key) {
    lateWait.current = { key, wait: null };
  }
  // The open's telemetry notes when the decision was only the hold running out.
  const cycle = openCycleFor(intent.surface);
  useEffect(() => {
    if (cycle && lateWait.current.wait === true) cycle.landedAfterHold = true;
  });
  const boundaryAt = intent.hint.unreadBoundaryAt;
  if (
    boundaryAt === undefined ||
    intent.surface.kind !== 'channel' ||
    status === 'resolving' ||
    !(isPending || lateWait.current.wait === true)
  ) {
    return { placement: 'pending', lateDivider: false };
  }
  const input = {
    rows,
    conversations: window.conversations,
    boundaryAt,
    lastActivityAt: intent.hint.unreadLastActivityAt,
    hasReachedStart: window.hasReachedStart,
    isInitialLoadComplete: window.isInitialLoadComplete,
    isLive: window.isLive,
    hasInitialLoadError: window.initialLoadError !== null,
  };
  const placement = unreadPlacementOf({ ...input, hasHoldExpired });
  const withoutHold = unreadPlacementOf({ ...input, hasHoldExpired: false });
  lateWait.current.wait = nextLateWait(lateWait.current.wait, {
    isPending,
    placement,
    withoutHold,
    isLateClosed: lateClosedKey === key,
  });
  return { placement, lateDivider: lateWait.current.wait === true && withoutHold === 'divider' };
};
