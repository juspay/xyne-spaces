import { useCallback, useRef, type RefObject } from 'react';
import type { LegendListRef } from '@legendapp/list/react-native';

import type { OpenState, LandingTarget } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import type { ListEvent } from './conversationList.types';
import { landingIdentity } from './landing';
import { isPlaced, rowKeyForTarget } from './placement';

type ListRef = RefObject<LegendListRef | null>;

/** How long after a tail landing late row measurements still pin the list to the end. */
const TAIL_SETTLE_MS = 1_500;

export const useLandingMetrics = ({
  listRef,
  rows,
  target,
  status,
  dataKey,
  onListEvent,
  onReport,
}: {
  listRef: ListRef;
  rows: readonly ChatRow[];
  target: LandingTarget | null;
  status: OpenState['status'];
  dataKey: string;
  onListEvent: (event: ListEvent) => void;
  /** Runs at every report: the viewport or a row size changed. */
  onReport: () => void;
}): (() => void) => {
  const lastSignature = useRef<string | null>(null);
  // Until then, rows measured after a tail landing keep the list at the real end.
  const settleTailUntil = useRef(0);

  const report = useCallback((): void => {
    onReport();
    if ((status !== 'placing' && status !== 'ready') || !target) {
      return;
    }
    const list = listRef.current;
    const viewport = list?.getState?.();
    if (!viewport) {
      return;
    }
    const key = rowKeyForTarget(rows, target);
    const position = key ? viewport.positionByKey(key) : undefined;
    const placed = isPlaced(target, {
      ...(position === undefined ? {} : { position }),
      scroll: viewport.scroll,
      scrollLength: viewport.scrollLength,
      readyToRender: true,
      isAtEnd: viewport.isAtEnd,
    });
    if (!placed) {
      return;
    }
    const shortOf = viewport.contentLength - viewport.scroll - viewport.scrollLength;
    const signature = `${dataKey}:${landingIdentity(target)}:placed`;
    if (lastSignature.current === signature) {
      // A thread lands on estimated heights; rows measured just after can leave the newest reply
      // under the composer while the list still counts as at the end (a user who scrolled away
      // is not at the end, and stays put).
      if (
        target.kind === 'tail' &&
        Date.now() < settleTailUntil.current &&
        viewport.isAtEnd &&
        shortOf > 1
      ) {
        void list?.scrollToEnd?.({ animated: false });
      }
      return;
    }
    lastSignature.current = signature;
    if (target.kind === 'tail') settleTailUntil.current = Date.now() + TAIL_SETTLE_MS;
    // The whole chat fits on one screen (a new DM): its rows are packed to the end, and only the
    // end keeps them above the composer.
    const fitsOneScreen = viewport.contentLength <= viewport.scrollLength + 1;
    if (
      (target.kind === 'tail' && viewport.isAtEnd && shortOf > 1) ||
      (target.kind === 'unread' &&
        position !== undefined &&
        (fitsOneScreen ||
          (viewport.isAtEnd && shortOf > 1 && position - shortOf >= viewport.scroll)))
    ) {
      // The initial scroll was clamped before the last rows were measured, so "at end" can stop
      // a row short and leave the newest message, or the first unread one, under the composer.
      // Finish at the real end; an unread divider stays in view.
      void list?.scrollToEnd?.({ animated: false });
    }
    onListEvent({ type: 'landingConfirmed', metrics: { targetPlaced: true } });
  }, [dataKey, listRef, onListEvent, onReport, rows, status, target]);

  return report;
};
