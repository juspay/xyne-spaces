import type { ChatUnreadPlacement } from '@/src/features/chat/unread/unreadPlacement';

import { EMPTY_FACTS, type DataFacts, type LandingTarget } from '../machine/openState';
import { windowContainsTarget, type TargetableRow } from './windowContainsTarget';

export type WindowFactsInput = {
  conversations: readonly TargetableRow[];
  isInitialLoadComplete: boolean;
  hasReachedStart: boolean;
  initialLoadError?: string | null;
};

/**
 * An anchor can only be ruled out once its position is known and the window
 * reaches it. A thread window reports complete as soon as it has any row, so
 * a reply newer than every row only means the subscription has not caught up.
 */
const reachesAnchor = (rows: readonly TargetableRow[], target: LandingTarget): boolean =>
  target.kind !== 'anchor' ||
  (target.createdAt > 0 && rows.some(row => (row.createdAt ?? 0) >= target.createdAt));

export const deriveDataFacts = (
  window: WindowFactsInput,
  target: LandingTarget,
  unreadPlacement: ChatUnreadPlacement = 'pending',
): DataFacts => {
  const liveRows = window.conversations;
  return {
    ...EMPTY_FACTS,
    hasPaintableRows: liveRows.length > 0,
    containsTarget: windowContainsTarget(liveRows, target),
    liveIsAuthoritative: window.isInitialLoadComplete,
    expansionExhausted: window.hasReachedStart && reachesAnchor(liveRows, target),
    isInitialLoadComplete: window.isInitialLoadComplete,
    liveLoadFailed: Boolean(window.initialLoadError),
    unreadPlacement,
  };
};

export const isSameDataFacts = (a: DataFacts, b: DataFacts): boolean =>
  a.hasPaintableRows === b.hasPaintableRows &&
  a.containsTarget === b.containsTarget &&
  a.liveIsAuthoritative === b.liveIsAuthoritative &&
  a.expansionExhausted === b.expansionExhausted &&
  a.isInitialLoadComplete === b.isInitialLoadComplete &&
  a.liveLoadFailed === b.liveLoadFailed &&
  a.unreadPlacement === b.unreadPlacement;
