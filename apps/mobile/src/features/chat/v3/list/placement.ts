import type { ChatRow } from '../model/chatRow.types';
import { keyExtractor } from '../model/rowType';
import type { LandingTarget } from '../machine/openState';
import { landingIndex } from './landing';
import { UNREAD_DIVIDER_TOP_OFFSET } from '@/src/features/chat/unread/unreadPlacement';
import { ANCHORED_VIEW_POSITION } from './legendListProps';

/** A row's place in the viewport: a share of its height, or a fixed distance from the top. */
export type ScrollPlace =
  { index: number; viewPosition: number } | { index: number; viewOffset: number };

export type PlacementPlan =
  | { mode: 'declarative'; initialScrollIndex: ScrollPlace }
  | { mode: 'declarative'; initialScrollAtEnd: true }
  | ({ mode: 'imperative' } & ScrollPlace)
  | { mode: 'none' };

export type PlacementSnapshot = {
  position?: number;
  size?: number;
  scroll: number;
  scrollLength: number;
  readyToRender: boolean;
  isAtEnd: boolean;
};

const packTail = (
  rows: readonly ChatRow[],
  isFirstMountForDataKey: boolean,
  isReanchor: boolean,
  packAtEnd: boolean,
): PlacementPlan => {
  if (isReanchor && rows.length > 0) {
    return { mode: 'imperative', index: rows.length - 1, viewPosition: 1 };
  }
  return isFirstMountForDataKey && packAtEnd
    ? { mode: 'declarative', initialScrollAtEnd: true }
    : { mode: 'none' };
};

export const placementPlan = (
  rows: readonly ChatRow[],
  target: LandingTarget | null,
  isFirstMountForDataKey: boolean,
  isReanchor: boolean,
  packAtEnd = true,
): PlacementPlan => {
  if (!target) {
    return { mode: 'none' };
  }
  if (target.kind === 'tail') {
    return packTail(rows, isFirstMountForDataKey, isReanchor, packAtEnd);
  }
  const index = landingIndex(rows, target);
  if (index === null) {
    return { mode: 'none' };
  }
  const scroll: ScrollPlace =
    target.kind === 'unread'
      ? { index, viewOffset: UNREAD_DIVIDER_TOP_OFFSET }
      : { index, viewPosition: ANCHORED_VIEW_POSITION };
  if (isReanchor) {
    return { mode: 'imperative', ...scroll };
  }
  if (isFirstMountForDataKey) {
    return { mode: 'declarative', initialScrollIndex: scroll };
  }
  return { mode: 'none' };
};

const near = (left: number, right: number, tolerancePx: number): boolean =>
  Math.abs(left - right) <= tolerancePx;

export const isPlaced = (
  target: LandingTarget,
  snapshot: PlacementSnapshot,
  tolerancePx = 8,
): boolean => {
  if (!snapshot.readyToRender) {
    return false;
  }
  if (target.kind === 'tail') {
    return snapshot.isAtEnd;
  }
  if (snapshot.position === undefined) {
    return false;
  }
  // A short last screenful cannot scroll the divider up to its offset: the end is as far as it
  // goes, if the divider is in view.
  if (
    target.kind === 'unread' &&
    snapshot.isAtEnd &&
    snapshot.position >= snapshot.scroll &&
    snapshot.position <= snapshot.scroll + snapshot.scrollLength
  ) {
    return true;
  }
  const expected =
    target.kind === 'unread'
      ? snapshot.scroll + UNREAD_DIVIDER_TOP_OFFSET
      : snapshot.scroll + ANCHORED_VIEW_POSITION * snapshot.scrollLength;
  return near(snapshot.position, expected, tolerancePx);
};

export const rowKeyForTarget = (rows: readonly ChatRow[], target: LandingTarget): string | null => {
  const index = landingIndex(rows, target);
  if (index === null) {
    return null;
  }
  const row = rows[index];
  return row ? keyExtractor(row) : null;
};
