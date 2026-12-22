import { useEffect } from 'react';
import type { ViewStyle } from 'react-native';
import {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import {
  CONVERSATION_SKELETON_PULSE_MS,
  CONVERSATION_SKELETON_PULSE_OPACITY,
} from '../constants/conversation';

/** A loading placeholder's opacity, breathing down and back unless motion is reduced. */
export function useSkeletonPulse(): ReturnType<typeof useAnimatedStyle<ViewStyle>> {
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(1);

  useEffect(() => {
    if (reduceMotion) return;
    pulse.set(
      withRepeat(
        withTiming(CONVERSATION_SKELETON_PULSE_OPACITY, {
          duration: CONVERSATION_SKELETON_PULSE_MS,
          easing: Easing.inOut(Easing.ease),
        }),
        -1,
        true,
      ),
    );
    return (): void => {
      cancelAnimation(pulse);
      // Motion turned off mid-pulse: the placeholder goes back to full strength rather than staying faded.
      pulse.set(1);
    };
  }, [pulse, reduceMotion]);

  return useAnimatedStyle<ViewStyle>(() => ({ opacity: pulse.get() }), [pulse]);
}
