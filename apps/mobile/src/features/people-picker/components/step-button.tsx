import { ArrowRight, Check } from 'lucide-react-native';
import { type ReactElement } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import Animated, {
  FadeIn,
  LayoutAnimationConfig,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type WithSpringConfig,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { DURATION, PRESSED_SCALE } from '@/src/design-system';
import {
  ACTION_BUTTON_SIZE,
  TAB_ICON_SIZE,
  TAB_BAR_HORIZONTAL_PADDING,
} from '@/src/features/bottom-navigation/constants';
import { PhoneGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

/** Above the home indicator, and above the keyboard while it is up. */
const STEP_BUTTON_GAP = 16;

/** How much room the button takes at the bottom: pad a list's end by this. */
export const STEP_BUTTON_CLEARANCE = ACTION_BUTTON_SIZE + STEP_BUTTON_GAP * 2;

const PRESS_SPRING = { damping: 18, stiffness: 320, mass: 0.6 } satisfies WithSpringConfig;
const ICON_ENTER = FadeIn.duration(DURATION.fast);

type StepButtonProps = {
  /** `next` moves on through the flow; `done` finishes it; `call` finishes it by ringing. */
  icon: 'next' | 'done' | 'call';
  accessibilityLabel: string;
  onPress: () => void;
  /** Working: a spinner in place of the icon, and presses ignored. */
  busy?: boolean;
};

/**
 * The flow's round button at the bottom right: on to the next step, or done.
 *
 * Rides on top of the keyboard, following it frame by frame as it opens and
 * closes, so it is always within reach of the thumb that is typing. Lines up
 * with the tab screens' quick-action button, so the flow opens with the
 * button where the one that started it was.
 */
export function StepButton({
  icon,
  accessibilityLabel,
  onPress,
  busy = false,
}: StepButtonProps): ReactElement {
  const insets = useSafeAreaInsets();
  const onAccent = useCSSVariable('--color-spaces-accent-foreground') as string;
  const pressed = useSharedValue(0);

  const pressAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - PRESSED_SCALE) * pressed.get() }],
  }));

  return (
    <KeyboardStickyView
      // Its resting place already clears the home indicator; over the keyboard
      // that inset is under the keyboard, so it gives it back.
      offset={{ closed: 0, opened: insets.bottom }}
      pointerEvents='box-none'
      style={[styles.dock, { bottom: insets.bottom + STEP_BUTTON_GAP }]}
    >
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ busy, disabled: busy }}
        disabled={busy}
        onPress={onPress}
        onPressIn={() => {
          pressed.set(withSpring(1, PRESS_SPRING));
          void haptics.buttonTap();
        }}
        onPressOut={() => {
          pressed.set(withSpring(0, PRESS_SPRING));
        }}
      >
        <Animated.View className='bg-spaces-accent' style={[styles.button, pressAnimatedStyle]}>
          {/* The icon fades in when it changes, not when the screen opens. */}
          <LayoutAnimationConfig skipEntering>
            {busy ? (
              <Animated.View key='busy' entering={ICON_ENTER}>
                <ActivityIndicator color={onAccent} />
              </Animated.View>
            ) : (
              <Animated.View key={icon} entering={ICON_ENTER}>
                {icon === 'call' ? (
                  <PhoneGlyph size={TAB_ICON_SIZE} color={onAccent} />
                ) : icon === 'next' ? (
                  <ArrowRight size={TAB_ICON_SIZE} color={onAccent} strokeWidth={2.2} />
                ) : (
                  <Check size={TAB_ICON_SIZE} color={onAccent} strokeWidth={2.2} />
                )}
              </Animated.View>
            )}
          </LayoutAnimationConfig>
        </Animated.View>
      </Pressable>
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    right: TAB_BAR_HORIZONTAL_PADDING,
  },
  button: {
    width: ACTION_BUTTON_SIZE,
    height: ACTION_BUTTON_SIZE,
    borderRadius: ACTION_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
