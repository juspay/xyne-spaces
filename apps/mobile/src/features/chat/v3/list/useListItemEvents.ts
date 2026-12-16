import { useCallback, type Dispatch } from 'react';

import type { ChatRow } from '../model/chatRow.types';
import type { ScrollModeEvent } from './anchoring';
import type { ListEvent } from './conversationList.types';
import { dateFromVisibleRow } from './conversationListHelpers';

/** The list's drag, first-visible and size callbacks, wired to the hooks that own each report. */
export const useListItemEvents = ({
  dispatchMode,
  onUserScroll,
  onListEvent,
  markListLayoutReady,
  rememberDate,
  reportLandingMetrics,
  reportVisible,
  recordItemSizeChanged,
}: {
  dispatchMode: Dispatch<ScrollModeEvent>;
  onUserScroll: () => void;
  onListEvent: (event: ListEvent) => void;
  markListLayoutReady: () => void;
  rememberDate: (date: number | null) => void;
  reportLandingMetrics: () => void;
  reportVisible: (item: ChatRow) => void;
  recordItemSizeChanged: (info: { size: number; itemKey: string }) => void;
}): {
  onScrollBeginDrag: () => void;
  onFirstVisibleItemChanged: (info: { item: ChatRow }) => void;
  onItemSizeChanged: (info: { size: number; itemKey: string }) => void;
} => ({
  onScrollBeginDrag: useCallback((): void => {
    dispatchMode({ type: 'userDrag' });
    onUserScroll();
    onListEvent({ type: 'userTookOwnership' });
  }, [dispatchMode, onListEvent, onUserScroll]),
  onFirstVisibleItemChanged: useCallback(
    ({ item }: { item: ChatRow }): void => {
      markListLayoutReady();
      // A separator at the top is the date already: a floating pill would repeat it.
      rememberDate(item.type === 'date' ? null : dateFromVisibleRow(item));
      reportLandingMetrics();
      reportVisible(item);
    },
    [markListLayoutReady, rememberDate, reportLandingMetrics, reportVisible],
  ),
  onItemSizeChanged: useCallback(
    (info: { size: number; itemKey: string }): void => {
      recordItemSizeChanged(info);
      reportLandingMetrics();
    },
    [recordItemSizeChanged, reportLandingMetrics],
  ),
});
