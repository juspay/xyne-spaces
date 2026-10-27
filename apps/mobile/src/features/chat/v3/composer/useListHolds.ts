import { useEffect } from 'react';
import { KeyboardController } from 'react-native-keyboard-controller';

import { useTapDismissKeyboard } from './useTapDismissKeyboard';

/**
 * What v2 holds still around the list: rows while a sheet covers them (`frozen`), the composer
 * under the skeleton (`composerHeld`, which also drops the keyboard), and a tap-to-dismiss on
 * thread lists. `composerHeld` is the skeleton signal, as v2 `shouldHoldChatComposer`.
 */
export const useListHolds = (
  freeze: { set: (value: boolean) => void },
  frozen: boolean,
  composerHeld: boolean,
  isThread: boolean,
): ReturnType<typeof useTapDismissKeyboard> => {
  useEffect(() => {
    if (!frozen) {
      return undefined;
    }
    freeze.set(true);
    return (): void => freeze.set(false);
  }, [freeze, frozen]);
  useEffect(() => {
    if (composerHeld && KeyboardController.isVisible()) {
      void KeyboardController.dismiss();
    }
  }, [composerHeld]);
  return useTapDismissKeyboard(isThread);
};
