import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject } from 'react';
import type { LegendListRef } from '@legendapp/list/react-native';

import type { ChatInputSendHandler } from '@/src/components/input-composer';
import { UNREAD_DIVIDER_TOP_OFFSET } from '@/src/features/chat/unread/unreadPlacement';

import type { ChatRow } from '../model/chatRow.types';
import type { ScrollMode, ScrollModeEvent } from './anchoring';

/**
 * An unread open that landed on the newest message because its hold ran out gets one move to
 * the divider when the rows bring it, unless the user has scrolled or sent since. The list
 * first stops following the tail (`isTailReleased`), then scrolls, so its scroll-to-end cannot
 * undo the move. Returns the send handler to use, which notes that the user sent.
 */
export const useLateUnreadDivider = ({
  listRef,
  rows,
  enabled,
  listLayoutReady,
  modeRef,
  dispatchMode,
  dataKey,
  onSend,
}: {
  listRef: RefObject<LegendListRef | null>;
  rows: readonly ChatRow[];
  enabled: boolean;
  listLayoutReady: boolean;
  modeRef: RefObject<ScrollMode>;
  dispatchMode: Dispatch<ScrollModeEvent>;
  dataKey: string;
  onSend: ChatInputSendHandler;
}): { onSend: ChatInputSendHandler; isTailReleased: boolean } => {
  const hasSentRef = useRef(false);
  const consumed = useRef<string | null>(null);
  const scrolled = useRef<string | null>(null);
  const [releasedKey, setReleasedKey] = useState<string | null>(null);
  const dividerAt = rows.findIndex(row => row.type === 'unread-divider');
  useEffect(() => {
    if (!enabled || !listLayoutReady || dividerAt < 0 || consumed.current === dataKey) {
      return;
    }
    consumed.current = dataKey;
    if (modeRef.current !== 'follow-tail' || hasSentRef.current) {
      return;
    }
    // From here on the list keeps what the user sees, as after a drag.
    dispatchMode({ type: 'userDrag' });
    setReleasedKey(dataKey);
  }, [dataKey, dispatchMode, dividerAt, enabled, listLayoutReady, modeRef]);
  useEffect(() => {
    if (releasedKey !== dataKey || dividerAt < 0 || scrolled.current === dataKey) {
      return;
    }
    scrolled.current = dataKey;
    void listRef.current?.scrollToIndex({
      index: dividerAt,
      viewOffset: UNREAD_DIVIDER_TOP_OFFSET,
      animated: false,
    });
  }, [dataKey, dividerAt, listRef, releasedKey]);
  const trackedSend = useCallback<ChatInputSendHandler>(
    (payload, restore) => {
      hasSentRef.current = true;
      onSend(payload, restore);
    },
    [onSend],
  );
  return { onSend: trackedSend, isTailReleased: releasedKey === dataKey };
};
