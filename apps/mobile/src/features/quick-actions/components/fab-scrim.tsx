import { type ReactElement } from 'react';
import { Platform, Pressable, StyleSheet } from 'react-native';
import { BlurView } from 'expo-blur';
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
  withDelay,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, OPACITY, cssVar, useIsDark } from '@/src/design-system';
import { useVisualEffects } from '@/src/ui/chrome-blur';
import { withAlpha } from '@/src/utils/color';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedBlurView = Animated.createAnimatedComponent(BlurView);

type ScrimProps = { isOpen: SharedValue<boolean> };

const FADE = { duration: DURATION.slow } as const;

/**
 * The dim behind the menu, and what closes it.
 *
 * `pointerEvents` is animated alongside the fade, and that is not optional.
 * Hit testing ignores opacity: a scrim at `opacity: 0` is still a full-screen
 * touch target, and this one is portalled above the tab bar, so leaving it
 * live swallows every tap on the app — the list, the bar, everything.
 *
 */
export function FabBackdrop({ isOpen }: ScrimProps): ReactElement {
  const isDark = useIsDark();
  const backdrop = useCSSVariable(cssVar('backdrop')) as string | undefined;
  // Where there is no blur (Android, or blur off in Settings) the dim is a plain fade,
  // heavier over the dark theme so it still reads.
  const { blur } = useVisualEffects();
  const isPlain = Platform.OS === 'android' || !blur;

  const blurProps = useAnimatedProps(() => {
    if (isPlain) return { intensity: 0 };
    return { intensity: withTiming(isOpen.get() ? 60 : 0, FADE) };
  });

  const containerStyle = useAnimatedStyle(() => {
    const open = isOpen.get();
    return {
      pointerEvents: open ? 'auto' : 'none',
      // The blur draws its own dim, so only the plain dim fades this.
      opacity: isPlain ? withTiming(open ? 1 : 0, FADE) : 1,
    };
  });

  const close = (): void => {
    isOpen.set(false);
  };

  if (isPlain) {
    return (
      <AnimatedPressable
        onPress={close}
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: withAlpha(backdrop, isDark ? OPACITY['scrim-strong'] : OPACITY.scrim),
          },
          containerStyle,
        ]}
      />
    );
  }

  return (
    <AnimatedPressable style={[StyleSheet.absoluteFill, containerStyle]} onPress={close}>
      <AnimatedBlurView
        tint={isDark ? 'dark' : 'light'}
        style={StyleSheet.absoluteFill}
        animatedProps={blurProps}
      />
    </AnimatedPressable>
  );
}

/**
 * The second iOS blur, on top.
 *
 * Reads backwards and is meant to: it is clear while the menu is open and
 * blurs as it closes, so the screen softens for the moment the pills are
 * folding away. The 150ms delay on the fade-out is what lets them get out
 * first.
 */
export function FabOverlay({ isOpen }: ScrimProps): ReactElement | null {
  const isDark = useIsDark();
  const { blur } = useVisualEffects();
  const isShown = Platform.OS === 'ios' && blur;

  const containerStyle = useAnimatedStyle(() => {
    if (!isShown) return { opacity: 0 };
    return { opacity: isOpen.get() ? withTiming(1, FADE) : withDelay(150, withTiming(0, FADE)) };
  });

  const blurProps = useAnimatedProps(() => {
    if (!isShown) return { intensity: 0 };
    return { intensity: withTiming(isOpen.get() ? 0 : 40, { duration: DURATION.normal }) };
  });

  if (!isShown) return null;

  return (
    <Animated.View pointerEvents='none' style={[StyleSheet.absoluteFill, containerStyle]}>
      <AnimatedBlurView
        tint={isDark ? 'dark' : 'light'}
        style={StyleSheet.absoluteFill}
        animatedProps={blurProps}
      />
    </Animated.View>
  );
}
