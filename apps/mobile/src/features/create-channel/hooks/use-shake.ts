import type { ComponentProps } from 'react';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
  type WithTimingConfig,
} from 'react-native-reanimated';

const STEP = { duration: 50 } satisfies WithTimingConfig;

export type ShakeAnimatedStyle = ComponentProps<typeof Animated.View>['style'];

type Shake = {
  shakeAnimatedStyle: ShakeAnimatedStyle;
  shake: () => void;
};

/** A quick side-to-side shake, for "this is what's missing". */
export function useShake(): Shake {
  const offset = useSharedValue(0);

  const shakeAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.get() }],
  }));

  const shake = (): void => {
    offset.set(
      withSequence(
        withTiming(-8, STEP),
        withTiming(8, STEP),
        withTiming(-6, STEP),
        withTiming(6, STEP),
        withTiming(0, STEP),
      ),
    );
  };

  return { shakeAnimatedStyle, shake };
}
