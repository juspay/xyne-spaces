import { useCallback, useRef, type RefObject } from 'react';
import type { LegendListRef } from '@legendapp/list/react-native';

import type { ChatRow } from '../model/chatRow.types';
import type { ListEvent } from './conversationList.types';
import { visibleRowForReadCursor } from './landing';

/** Tells the screen which message is in view, for the read cursor. */
export const useReportVisible = ({
  listRef,
  rows,
  onListEvent,
  syncViewport,
}: {
  listRef: RefObject<LegendListRef | null>;
  rows: readonly ChatRow[];
  onListEvent: (event: ListEvent) => void;
  syncViewport: () => boolean;
}): {
  reportVisible: (item?: ChatRow | null) => void;
  syncViewportAndRead: () => boolean;
} => {
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const reportVisible = useCallback(
    (item: ChatRow | null = null): void => {
      const atEnd = listRef.current?.getState()?.isAtEnd === true;
      onListEvent({
        type: 'visible',
        row: visibleRowForReadCursor(item, rowsRef.current, atEnd),
        atEnd,
      });
    },
    [listRef, onListEvent],
  );
  const syncViewportAndRead = useCallback((): boolean => {
    const ok = syncViewport();
    if (ok) {
      reportVisible();
    }
    return ok;
  }, [reportVisible, syncViewport]);
  return { reportVisible, syncViewportAndRead };
};
