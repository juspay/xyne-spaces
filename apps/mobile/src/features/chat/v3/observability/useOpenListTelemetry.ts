import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { AppState } from 'react-native';
import type { LegendListRef } from '@legendapp/list/react-native';

import { isMeasuredRowVisible } from '@/src/features/chat/v2/landing/messageLanding';

import type { OpenSurface } from '../intent/openIntent.types';
import { landingIdentity } from '../list/landing';
import type { LandingTarget } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import { keyExtractor } from '../model/rowType';
import { noteRowsVisible, openCycleFor } from './openCycle';
import {
  reportRevealed,
  reportSkeletonShown,
  reportUnreadOutcome,
  type UnreadOutcomeTrigger,
} from './openReveal';

type ListRef = RefObject<LegendListRef | null>;

/**
 * The unread open's one outcome event. `reportSeen` is for the list's scroll and layout
 * callbacks: it costs two checks until the divider is on screen. `track` is for the rest.
 */
export const useUnreadOutcome = ({
  surface,
  rows,
  isError,
  listRef,
}: {
  surface: OpenSurface;
  rows: readonly ChatRow[];
  isError: boolean;
  listRef: ListRef;
}): { track: (trigger: UnreadOutcomeTrigger) => void; reportSeen: () => void } => {
  const cycle = openCycleFor(surface);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const isErrorRef = useRef(isError);
  isErrorRef.current = isError;

  const track = useCallback(
    (trigger: UnreadOutcomeTrigger): void => {
      if (!cycle?.isUnreadOpen || cycle.didLogUnreadOutcome) return;
      try {
        const current = rowsRef.current;
        const list = listRef.current?.getState?.();
        const dividerAt = current.findIndex(row => row.type === 'unread-divider');
        const divider = current[dividerAt];
        const key = divider ? keyExtractor(divider) : null;
        const wasDividerSeen =
          !!list &&
          key !== null &&
          isMeasuredRowVisible({
            state: list,
            key,
            index: dividerAt,
            readableTop: 0,
            readableBottom: list.scrollLength,
          });
        const position = !wasDividerSeen && list && key ? list.positionByKey(key) : undefined;
        reportUnreadOutcome(cycle, trigger, {
          rows: current,
          wasDividerSeen,
          loadError: isErrorRef.current,
          ...(list && position !== undefined
            ? { unseenDivider: { topPx: position - list.scroll, viewportPx: list.scrollLength } }
            : {}),
        });
      } catch {
        // Telemetry must never break the list.
      }
    },
    [cycle, listRef],
  );
  const reportSeen = useCallback((): void => track('scroll'), [track]);

  useLayoutEffect(() => (): void => track('leave'), [track]);
  useEffect(() => {
    if (!cycle?.isUnreadOpen) return;
    const subscription = AppState.addEventListener('change', appState => {
      if (appState === 'background') track('background');
    });
    return (): void => subscription.remove();
  }, [cycle, track]);
  return { track, reportSeen };
};

/**
 * The open's skeleton and reveal marks, its first-paint timing, and the unread outcome once
 * the list is shown. `showSkeleton` is the list's own cover: an error replaces it too.
 */
export const useOpenListTelemetry = ({
  surface,
  rows,
  target,
  dataKey,
  showSkeleton,
  listLayoutReady,
  trackUnread,
}: {
  surface: OpenSurface;
  rows: readonly ChatRow[];
  target: LandingTarget | null;
  dataKey: string;
  showSkeleton: boolean;
  listLayoutReady: boolean;
  trackUnread: (trigger: UnreadOutcomeTrigger) => void;
}): void => {
  const cycle = openCycleFor(surface);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const targetRef = useRef(target);
  targetRef.current = target;
  // A re-anchor on a mounted screen is a new landing: its marks go out again.
  const landing = target ? landingIdentity(target) : null;

  useEffect(() => {
    if (!cycle) return;
    if (showSkeleton) {
      reportSkeletonShown(cycle, dataKey);
    } else {
      reportRevealed(cycle, dataKey, targetRef.current, rowsRef.current);
    }
  }, [cycle, dataKey, landing, showSkeleton]);

  useEffect(() => {
    if (cycle && listLayoutReady) noteRowsVisible(cycle);
  }, [cycle, listLayoutReady]);
  useEffect(() => {
    if (showSkeleton) return;
    const frame = requestAnimationFrame(() => trackUnread('reveal'));
    return (): void => cancelAnimationFrame(frame);
  }, [showSkeleton, trackUnread]);
};
