import { memo, type ReactElement } from 'react';
import { Text } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { CAUGHT_UP_GAP } from '../constants/conversation';

type CaughtUpMarkerProps = {
  visible: SharedValue<boolean>;
  /** The typing bar's live height; the caption sits just above it. */
  composerHeight: SharedValue<number>;
};

/**
 * Figma "You're all caught up": shown while the user drags past the newest
 * message and there is nothing newer, gone on release. Rides in the composer
 * dock, so it follows the bar and the keyboard.
 */
export const CaughtUpMarker = memo(function CaughtUpMarker({
  visible,
  composerHeight,
}: CaughtUpMarkerProps): ReactElement {
  // Shown and hidden only as the drag crosses the end, so `display` lays it out that rarely.
  const shownStyle = useAnimatedStyle(
    () => ({ display: visible.get() ? 'flex' : 'none' }),
    [visible],
  );
  // Lifted from the bottom by a transform, so following the bar frame by frame takes no layout pass.
  const liftStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: -(composerHeight.get() + CAUGHT_UP_GAP) }] }),
    [composerHeight],
  );

  return (
    <Animated.View
      pointerEvents='none'
      className='absolute bottom-0 left-0 right-0 items-center'
      style={[shownStyle, liftStyle]}
    >
      <Text className='text-body-xs font-spaces-normal text-spaces-muted'>
        {'🎉  You’re all caught up'}
      </Text>
    </Animated.View>
  );
});
