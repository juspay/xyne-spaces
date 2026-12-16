import { useCallback, useEffect, useRef, useState, type Dispatch } from 'react';
import type { LegendListRef } from '@legendapp/list/react-native';

import {
  distanceFromBottom,
  shouldReturnToFollowTail,
  TAIL_FOLLOW_THRESHOLD_PX,
} from './anchoring';
import type { ScrollMode, ScrollModeEvent } from './anchoring';

/**
 * Viewport tracking and the jump-to-latest affordance.
 *
 * Lives outside `ConversationList` because it is a self-contained concern:
 * read the live viewport, decide whether the user has drifted away from the
 * tail, and hand back the two callbacks the list wires to LegendList. The list
 * renders; it does not own scroll bookkeeping.
 *
 * The chevron also shows while the window does not reach the newest stored rows: the press then
 * asks for the newest (`onOpenLatest`) instead of scrolling to the end of what is loaded, and
 * scrolls once the window has it.
 *
 * `distanceRef` is deliberately a ref, not state — it changes every scroll frame
 * and nothing renders from it directly (C3: refs are for non-render values).
 */
export const useViewportTracking = ({
  listRef,
  modeRef,
  dispatchMode,
  onViewportScroll,
  reportLandingMetrics,
  atNewest,
  onOpenLatest,
}: {
  listRef: React.RefObject<LegendListRef | null>;
  modeRef: React.RefObject<ScrollMode>;
  dispatchMode: Dispatch<ScrollModeEvent>;
  onViewportScroll: () => void;
  reportLandingMetrics: () => void;
  atNewest: boolean;
  onOpenLatest: () => void;
}): {
  distanceRef: React.RefObject<number>;
  showJumpToLatest: boolean;
  syncViewport: () => boolean;
  onJumpToLatest: () => void;
} => {
  const distanceRef = useRef(0);
  const [isAway, setIsAway] = useState(false);
  const isLatestPending = useRef(false);

  const syncViewport = useCallback((): boolean => {
    const viewport = listRef.current?.getState();
    if (!viewport) {
      return false;
    }
    const wasAway = distanceRef.current > TAIL_FOLLOW_THRESHOLD_PX;
    distanceRef.current = distanceFromBottom(viewport);
    if (shouldReturnToFollowTail(modeRef.current, viewport.isAtEnd, wasAway)) {
      dispatchMode({ type: 'returnedToBottom' });
    }
    const away =
      modeRef.current !== 'follow-tail' && distanceRef.current > TAIL_FOLLOW_THRESHOLD_PX;
    setIsAway(prev => (prev === away ? prev : away));
    onViewportScroll();
    reportLandingMetrics();
    return true;
  }, [dispatchMode, listRef, modeRef, onViewportScroll, reportLandingMetrics]);

  const onJumpToLatest = useCallback((): void => {
    dispatchMode({ type: 'jumpedToTail' });
    if (atNewest) {
      listRef.current?.scrollToEnd({ animated: true });
      setIsAway(false);
      return;
    }
    isLatestPending.current = true;
    onOpenLatest();
  }, [atNewest, dispatchMode, listRef, onOpenLatest]);

  useEffect(() => {
    if (!atNewest || !isLatestPending.current) {
      return;
    }
    isLatestPending.current = false;
    listRef.current?.scrollToEnd({ animated: false });
    setIsAway(false);
  }, [atNewest, listRef]);

  return {
    distanceRef,
    showJumpToLatest: isAway || !atNewest,
    syncViewport,
    onJumpToLatest,
  };
};
