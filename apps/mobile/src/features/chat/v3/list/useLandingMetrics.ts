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
    onListEvent({ type: 'landingConfirmed', metrics: { targetPlaced: true } });
  }, [dataKey, listRef, onListEvent, onReport, rows, status, target]);

  return report;
};
