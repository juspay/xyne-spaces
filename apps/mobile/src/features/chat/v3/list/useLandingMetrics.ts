import { useCallback, useRef, type RefObject } from 'react';
import type { LegendListRef } from '@legendapp/list/react-native';

import type { OpenState, LandingTarget } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import type { ListEvent } from './conversationList.types';
import { landingIdentity } from './landing';
import { isPlaced, rowKeyForTarget } from './placement';

type ListRef = RefObject<LegendListRef | null>;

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
    const signature = `${dataKey}:${landingIdentity(target)}:placed`;
    if (lastSignature.current === signature) {
      return;
    }
    lastSignature.current = signature;
    const shortOf = viewport.contentLength - viewport.scroll - viewport.scrollLength;
    // The whole chat fits on one screen (a new DM): its rows are packed to the end, and only the
    // end keeps them above the composer.
    const fitsOneScreen = viewport.contentLength <= viewport.scrollLength + 1;
    if (
      target.kind === 'unread' &&
      position !== undefined &&
      (fitsOneScreen || (viewport.isAtEnd && shortOf > 1 && position - shortOf >= viewport.scroll))
    ) {
      // The initial scroll was clamped before the last rows were measured, so "at end" can stop
      // a row short and leave the first unread message under the composer. Finish at the real
      // end; the divider stays in view.
      void list?.scrollToEnd?.({ animated: false });
    }
    onListEvent({ type: 'landingConfirmed', metrics: { targetPlaced: true } });
  }, [dataKey, listRef, onListEvent, onReport, rows, status, target]);

  return report;
};
