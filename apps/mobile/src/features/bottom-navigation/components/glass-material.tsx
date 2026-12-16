import { type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';

import { RADIUS } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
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

/** The bar's edge is finer than other glass's: it spans the screen's width. */
const RIM_TOP_SHIFT = 0.5;
const RIM_BOTTOM_SHIFT = 0.25;

/**
 * The bar's surface — the pill, the menu panel it opens into, and the search
 * button. Liquid glass with Xyne Blur where the device can draw it, frosted
 * elsewhere: the screen behind it shows through under the bar's own colour.
 * The glass follows the surface's corner radius, animated or not.
 *
 * Edged with the glass rim, finer than elsewhere, plus the theme's glass shadow.
 */
export function GlassMaterial({
  children,
  style,
  borderRadius = RADIUS.xl,
}: GlassMaterialProps): ReactElement {
  const palette = useTabBarPalette();
  const animated = isSharedRadius(borderRadius);
  const staticRadius = animated ? undefined : borderRadius;

  const radiusStyle = useAnimatedStyle(() => {
    const radius = animated ? borderRadius.get() : staticRadius;
    return { borderRadius: radius };
  });

  return (
    <Animated.View
      collapsable={false}
      className='shadow-spaces-glass'
      style={[{ borderRadius: staticRadius }, radiusStyle, style]}
    >
      <Animated.View
        pointerEvents='box-none'
        style={[StyleSheet.absoluteFill, styles.clip, radiusStyle]}
      >
        <ChromeBlur variant='bar' color={palette.background} cornerRadius={borderRadius} />
        {/* Part of the glass: under the tabs, over the blur. */}
        <GlassRim radius={borderRadius} topShift={RIM_TOP_SHIFT} bottomShift={RIM_BOTTOM_SHIFT} />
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
