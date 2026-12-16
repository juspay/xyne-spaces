import { useCallback, useRef } from 'react';
import { Keyboard, type GestureResponderEvent } from 'react-native';
import { KeyboardController } from 'react-native-keyboard-controller';

import { consumeListTapDismissSuppression } from '@/src/utils/listTapDismissSuppression';

const MOVE_THRESHOLD = 8;

type TouchHandlers = {
  onTouchStart: (event: GestureResponderEvent) => void;
  onTouchMove: (event: GestureResponderEvent) => void;
  onTouchEnd: () => void;
};

/** Dismisses the keyboard on a tap anywhere on the list, not a drag (v2 `chat-thread`). */
export const useTapDismissKeyboard = (enabled: boolean): TouchHandlers | undefined => {
  const touchRef = useRef({ pageX: 0, pageY: 0, moved: false });
  const onTouchStart = useCallback((event: GestureResponderEvent): void => {
    const { pageX, pageY } = event.nativeEvent;
    touchRef.current = { pageX, pageY, moved: false };
  }, []);
  const onTouchMove = useCallback((event: GestureResponderEvent): void => {
    const { pageX, pageY } = event.nativeEvent;
    const start = touchRef.current;
    if (
      Math.abs(pageX - start.pageX) > MOVE_THRESHOLD ||
      Math.abs(pageY - start.pageY) > MOVE_THRESHOLD
    ) {
      start.moved = true;
    }
  }, []);
  const onTouchEnd = useCallback((): void => {
    if (!touchRef.current.moved && !consumeListTapDismissSuppression()) {
      Keyboard.dismiss();
      void KeyboardController.dismiss();
    }
  }, []);
  return enabled ? { onTouchStart, onTouchMove, onTouchEnd } : undefined;
};
