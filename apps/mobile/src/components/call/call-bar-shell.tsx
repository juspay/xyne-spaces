import type { ReactElement, ReactNode } from 'react';
import { StatusBar, View } from 'react-native';
import Animated, { Easing, SlideInUp, SlideOutUp } from 'react-native-reanimated';

import { useRawSafeAreaInsets } from '@/src/hooks/useRawSafeAreaInsets';
import { CALL_BAR_HEIGHT } from '@/src/hooks/useIsCallBarVisible';

const ANIMATION_MS = 250;
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);
const CORNER_R = 28;

/**
 * The bar across the top of the window for something running in the
 * background (a call, a recording): under the status bar, in `color`, with
 * scooped corners below it, sliding in and out from the top. Screens move down
 * under it through the content insets in the protected layout.
 */
export function CallBarShell({
  color,
  statusBarStyle,
  children,
}: {
  color: string;
  statusBarStyle: 'light-content' | 'dark-content';
  /** The bar's row, `CALL_BAR_HEIGHT` tall. */
  children: ReactNode;
}): ReactElement {
  const insets = useRawSafeAreaInsets();
  return (
    <>
      <StatusBar barStyle={statusBarStyle} />
      <Animated.View
        entering={SlideInUp.duration(ANIMATION_MS).easing(EASE_OUT)}
        exiting={SlideOutUp.duration(ANIMATION_MS).easing(EASE_OUT)}
        style={{
          paddingTop: insets.top,
          zIndex: 9999,
          backgroundColor: color,
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
        }}
      >
        <View>{children}</View>
        {([0, 1] as const).map(side => (
          <View
            key={side}
            pointerEvents='none'
            style={{
              position: 'absolute',
              top: insets.top + CALL_BAR_HEIGHT,
              [side ? 'right' : 'left']: 0,
              width: CORNER_R,
              height: CORNER_R,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                position: 'absolute',
                top: -CORNER_R,
                left: side ? -2 * CORNER_R : -CORNER_R,
                width: 4 * CORNER_R,
                height: 4 * CORNER_R,
                borderRadius: 2 * CORNER_R,
                borderWidth: CORNER_R,
                borderColor: color,
              }}
            />
          </View>
        ))}
      </Animated.View>
    </>
  );
}
