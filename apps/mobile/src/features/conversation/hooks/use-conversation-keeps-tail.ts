import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { KeyboardEvents } from 'react-native-keyboard-controller';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import type { ChatListHandle } from '@/src/features/chat/v2/components/chat/chat-list';

import { TYPING_BAR_SETTLE_MS } from '../constants/composer';
import { CONVERSATION_RETURN_SETTLE_MS } from '../constants/conversation';

/**
 * Keeps the conversation at its newest messages where the redesign would move it off them:
 *
 * - The typing bar grows (its tools row on focus, the edit strip, the
 *   attachment tray, another line), and the list's end space grows with it
 *   without scrolling, so the newest message went under the bar. Or it shrinks
 *   (an edit saved, a long message sent), and on Android the list keeps its
 *   offset, leaving a gap above the bar. Either way the list scrolls to its end
 *   once the bar has settled.
 * - The keyboard closes after the bar grew above it (the edit strip, say): the
 *   list gives back only the shift it made for the keyboard, leaving the newest
 *   message under the bar. Once the keyboard is down, the conversation returns to its end.
 * - A thread pushed over the conversation leaves it mounted, and the conversation's rows are
 *   measured again while the thread is up (a reply deleted there, say), which
 *   drifts the list off its end. Back in front, the conversation returns to its end.
 *
 * All only when the conversation was resting at its newest messages; scrolled up to
 * an older message, it stays put. Re-opened for another message (a
 * notification or search on the reused conversation), `openKey` changes and the new
 * target wins. Returns the dock's composer layout callback,
 * wrapped to follow the typing bar's height.
 */
export function useConversationKeepsTail(
  listRef: RefObject<ChatListHandle | null>,
  onComposerLayout: (event: LayoutChangeEvent) => void,
  openKey: string,
): (event: LayoutChangeEvent) => void {
  // Where the conversation was when another screen covered it, and which open it was; null
  // before the first cover.
  const leftAt = useRef<{ atTail: boolean; key: string } | null>(null);
  const openKeyRef = useLatestRef(openKey);
  // The typing bar's last height; null until it is first laid out.
  const barHeight = useRef<number | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => (): void => clearTimeout(settleTimer.current), []);

  useEffect(() => {
    let atTailBeforeHide = false;
    const willHide = KeyboardEvents.addListener('keyboardWillHide', () => {
      atTailBeforeHide = listRef.current?.isAtEnd() === true;
    });
    const didHide = KeyboardEvents.addListener('keyboardDidHide', () => {
      if (atTailBeforeHide && listRef.current?.isAtEnd() !== true) {
        void listRef.current?.scrollToEnd({ animated: true });
      }
      atTailBeforeHide = false;
    });
    return (): void => {
      willHide.remove();
      didHide.remove();
    };
  }, [listRef]);

  const handleComposerLayout = useCallback(
    (event: LayoutChangeEvent): void => {
      onComposerLayout(event);
      const height = event.nativeEvent.layout.height;
      const changed = barHeight.current !== null && height !== barHeight.current;
      barHeight.current = height;
      // Read before the list's end space follows the bar, so it is where the conversation rested.
      if (!changed || listRef.current?.isAtEnd() !== true) return;
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(() => {
        void listRef.current?.scrollToEnd({ animated: true });
      }, TYPING_BAR_SETTLE_MS);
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
        // conversation out again then), so the conversation goes to its end once more after.
        settle = setTimeout(() => {
          void listRef.current?.scrollToEnd({ animated: true });
        }, CONVERSATION_RETURN_SETTLE_MS);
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
