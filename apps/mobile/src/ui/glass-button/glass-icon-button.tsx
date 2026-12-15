import { type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { OPACITY } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GlassRim } from '@/src/ui/glass-rim';
import { haptics } from '@/src/utils/haptics';

import { useGlassColors } from './glass-colors';

/** A floating glass button is a 46dp circle. */
export const GLASS_BUTTON_SIZE = 46;

const PRESS_SCALE = 0.92;
const PRESS_SPRING = { damping: 18, stiffness: 320, mass: 0.6 } as const;

type GlassButtonSurfaceProps = {
  children: ReactNode;
  style?: ComponentProps<typeof Animated.View>['style'];
};

/**
 * The look of a floating glass button, without its behaviour: a circle of
 * glass with the icon centred on it. Liquid glass where the device can draw it,
 * frosted elsewhere; on Android it shows only what sits in a `BlurTarget`.
 */
export function GlassButtonSurface({ children, style }: GlassButtonSurfaceProps): ReactElement {
  const colors = useGlassColors();
  return (
    <Animated.View
      collapsable={false}
      style={[styles.surface, { boxShadow: colors.shadow }, style]}
    >
      <Animated.View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
        <ChromeBlur variant='bar' color={colors.surface} cornerRadius={GLASS_BUTTON_SIZE / 2} />
      </Animated.View>
      <GlassRim radius={GLASS_BUTTON_SIZE / 2} />
      {children}
    </Animated.View>
  );
}

type GlassIconButtonProps = {
  onPress: () => void;
  accessibilityLabel: string;
  /** The icon, sized and coloured by the caller. */
  children: ReactNode;
  disabled?: boolean;
};

/** A floating glass button: a header's back button, search, or any single action. */
export function GlassIconButton({
  onPress,
  accessibilityLabel,
  children,
  disabled = false,
}: GlassIconButtonProps): ReactElement {
  const pressed = useSharedValue(0);

  const pressAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - (1 - PRESS_SCALE) * pressed.get() }],
  }));

  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => {
        pressed.set(withSpring(1, PRESS_SPRING));
        void haptics.buttonTap();
      }}
      onPressOut={() => {
        pressed.set(withSpring(0, PRESS_SPRING));
      }}
      disabled={disabled}
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      hitSlop={4}
      style={disabled ? styles.disabled : undefined}
    >
      <GlassButtonSurface style={pressAnimatedStyle}>{children}</GlassButtonSurface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  surface: {
    width: GLASS_BUTTON_SIZE,
    height: GLASS_BUTTON_SIZE,
    borderRadius: GLASS_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clip: {
    borderRadius: GLASS_BUTTON_SIZE / 2,
    overflow: 'hidden',
  },
  disabled: {
    opacity: OPACITY.disabled,
  },
});
