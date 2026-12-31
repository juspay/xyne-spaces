import { type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';

import { RADIUS } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { useGlassColors } from '@/src/ui/glass-button';
import { GlassRim } from '@/src/ui/glass-rim';

import { useTabBarPalette } from '../constants';

export type GlassMaterialProps = {
  children: ReactNode;
  style?: ComponentProps<typeof Animated.View>['style'];
  borderRadius?: number | SharedValue<number>;
};

function isSharedRadius(value: number | SharedValue<number>): value is SharedValue<number> {
  return typeof value === 'object' && 'get' in value;
}

/** The bar's hairline: the reference app's tab bar's 0.4dp, top and bottom. */
const RIM_WIDTH = 0.4;

/**
 * The bar's surface — the pill, the menu panel it opens into, and the search
 * button. Liquid glass with Xyne Blur where the device can draw it, frosted
 * elsewhere: the screen behind it shows through under the bar's own colour.
 * The glass follows the surface's corner radius, animated or not.
 *
 * Edged and shadowed as the reference app's tab bar is, so it stands off the
 * rows under it rather than merging into them (`bar` glass).
 */
export function GlassMaterial({
  children,
  style,
  borderRadius = RADIUS.xl,
}: GlassMaterialProps): ReactElement {
  const palette = useTabBarPalette();
  const { shadow } = useGlassColors('bar');
  const animated = isSharedRadius(borderRadius);
  const staticRadius = animated ? undefined : borderRadius;

  const radiusStyle = useAnimatedStyle(() => {
    const radius = animated ? borderRadius.get() : staticRadius;
    return { borderRadius: radius };
  });

  return (
    <Animated.View
      collapsable={false}
      style={[{ borderRadius: staticRadius, boxShadow: shadow }, radiusStyle, style]}
    >
      <Animated.View
        pointerEvents='box-none'
        style={[StyleSheet.absoluteFill, styles.clip, radiusStyle]}
      >
        <ChromeBlur variant='bar' color={palette.background} cornerRadius={borderRadius} />
        {/* Part of the glass: under the tabs, over the blur. */}
        <GlassRim radius={borderRadius} kind='bar' topShift={RIM_WIDTH} bottomShift={RIM_WIDTH} />
        {children}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  clip: {
    overflow: 'hidden',
  },
});
