import { useState, useEffect } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * Hook to track keyboard height for positioning calculations: the open keyboard's height, else 0.
 * iOS reports it as the keyboard starts to move; Android once it has opened (the app draws
 * edge to edge, so the window does not resize for it).
 */
export function useKeyboardHeight(): number {
  const [keyboardHeight, setKeyboardHeight] = useState(() =>
    Keyboard.isVisible() ? (Keyboard.metrics()?.height ?? 0) : 0,
  );

  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const showSub = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', e => {
      setKeyboardHeight(e.endCoordinates.height);
    });

    const hideSub = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      setKeyboardHeight(0);
    });

    return (): void => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return keyboardHeight;
}
