import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import type { ChatListHandle } from '@/src/features/chat/v2/components/chat/chat-list';

import { TYPING_BAR_GROWTH_SETTLE_MS } from '../constants/composer';
import { ROOM_RETURN_SETTLE_MS } from '../constants/room';

/**
 * Keeps the room at its newest messages where the redesign would move it off them:
 *
 * - The typing bar grows (its tools row on focus, the edit strip, the
 *   attachment tray, another line), and the list's end space grows with it
 *   without scrolling, so the newest message went under the bar. The list
 *   scrolls to its end once the bar has settled.
 * - A thread pushed over the room leaves it mounted, and the room's rows are
 *   measured again while the thread is up (a reply deleted there, say), which
 *   drifts the list off its end. Back in front, the room returns to its end.
 *
 * Both only when the room was resting at its newest messages; scrolled up to
 * an older message, it stays put. Re-opened for another message (a
 * notification or search on the reused room), `openKey` changes and the new
 * target wins. Returns the dock's composer layout callback,
 * wrapped to follow the typing bar's growth.
 */
export function useRoomKeepsTail(
  listRef: RefObject<ChatListHandle | null>,
  onComposerLayout: (event: LayoutChangeEvent) => void,
  openKey: string,
): (event: LayoutChangeEvent) => void {
  // Where the room was when another screen covered it, and which open it was; null before the first cover.
  const leftAt = useRef<{ atTail: boolean; key: string } | null>(null);
  const openKeyRef = useLatestRef(openKey);
  // The typing bar's last height; null until it is first laid out.
  const barHeight = useRef<number | null>(null);
  const growthTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => (): void => clearTimeout(growthTimer.current), []);

  const handleComposerLayout = useCallback(
    (event: LayoutChangeEvent): void => {
      onComposerLayout(event);
      const height = event.nativeEvent.layout.height;
      const grew = barHeight.current !== null && height > barHeight.current;
      barHeight.current = height;
      // Read before the list's end space follows the bar, so it is where the room rested.
      if (!grew || listRef.current?.isAtEnd() !== true) return;
      clearTimeout(growthTimer.current);
      growthTimer.current = setTimeout(() => {
        void listRef.current?.scrollToEnd({ animated: true });
      }, TYPING_BAR_GROWTH_SETTLE_MS);
    },
    [listRef, onComposerLayout],
  );

  useFocusEffect(
    useCallback(() => {
      const left = leftAt.current;
      const returnToTail = left?.atTail === true && left.key === openKeyRef.current;
      leftAt.current = null;
      let settle: ReturnType<typeof setTimeout> | undefined;
      if (returnToTail) {
        void listRef.current?.scrollToEnd({ animated: false });
        // The last rows can still change as the thread screen leaves (iOS lays the
        // room out again then), so the room goes to its end once more after.
        settle = setTimeout(() => {
          void listRef.current?.scrollToEnd({ animated: true });
        }, ROOM_RETURN_SETTLE_MS);
      }
      return (): void => {
        clearTimeout(settle);
        leftAt.current = {
          atTail: listRef.current?.isAtEnd() === true,
          key: openKeyRef.current,
        };
      };
    }, [listRef, openKeyRef]),
  );

  return handleComposerLayout;
}
