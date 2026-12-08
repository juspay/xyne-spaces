import { type ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedProps,
  useAnimatedStyle,
} from 'react-native-reanimated';
import { useCSSVariable, useUniwind } from 'uniwind';

import { BlurSurface } from '@/modules/xyne-blur';

import { useVisualEffects } from './visual-effects';

/**
 * How much of the surface's own colour lies over the blur.
 *
 * - Header: the header colour at alpha 216/255 in a light theme and 178/255 in
 *   a dark one. Dark is lighter-handed because dark content shows less through
 *   a dark tint.
 * - Bar: the bar colour at 76% over the frost, 85% over glass — glass shows
 *   the content far sharper, so it takes more tint to keep icons readable.
 * - Menu: the menu colour at 82% over the frost, enough for its rows to read
 *   over whatever list is behind it; 85% over glass, as for the bar.
 */
const TINT_ALPHA = {
  header: { light: 216 / 255, dark: 178 / 255 },
  bar: { light: 0.76, dark: 0.76 },
  menu: { light: 0.82, dark: 0.82 },
} as const;

const GLASS_TINT_ALPHA = 0.85;

/**
 * Which surfaces are glass. The bar's floating pieces and menus are; the
 * header, which spans the screen edge to edge, stays frosted — glass reads as
 * a pane only when its rounded rim is on show.
 */
const USES_GLASS = { header: false, bar: true, menu: true } as const;

export type ChromeBlurVariant = keyof typeof TINT_ALPHA;

export type ChromeBlurProps = {
  variant: ChromeBlurVariant;
  /** The surface's own colour — what it was painted solid in before. */
  color: string;
  /** The corner radius of the surface this fills; glass bends light along it. */
  cornerRadius?: number | SharedValue<number>;
};

const AnimatedBlurSurface = Animated.createAnimatedComponent(BlurSurface);

function isSharedRadius(value: number | SharedValue<number>): value is SharedValue<number> {
  return typeof value === 'object' && 'get' in value;
}

/**
 * The frosted background for the Spaces header and bottom bar — liquid glass
 * for the bar, where the device can draw it and the user has it on. Lay it
 * first inside the surface; it fills it.
 *
 * Follows the theme by itself: the colours come from theme tokens, and a theme
 * switch hands the native surface new ones. With blur off in Settings → Power
 * saving, and no glass, it is the surface's colour alone, with no native blur.
 *
 * Only shows content that sits inside a `BlurTarget` (Android). Wrap a
 * screen's list in one; never wrap the surface itself.
 */
export function ChromeBlur({ variant, color, cornerRadius = 0 }: ChromeBlurProps): ReactElement {
  const { blur, glass } = useVisualEffects();
  const isGlass = USES_GLASS[variant] && glass;

  // Which kind of radius it is gets settled here: the worklets below run on
  // the UI thread, where a plain JS helper cannot be called.
  const sharedRadius = isSharedRadius(cornerRadius) ? cornerRadius : null;
  const staticRadius = sharedRadius ? 0 : (cornerRadius as number);

  if (!blur && !isGlass) {
    return <PlainChrome color={color} sharedRadius={sharedRadius} staticRadius={staticRadius} />;
  }
  return (
    <BlurredChrome
      variant={variant}
      color={color}
      isGlass={isGlass}
      sharedRadius={sharedRadius}
      staticRadius={staticRadius}
    />
  );
}

type ChromeRadius = {
  /** A radius that animates (the pill opening into the menu), or null for `staticRadius`. */
  sharedRadius: SharedValue<number> | null;
  staticRadius: number;
};

function BlurredChrome({
  variant,
  color,
  isGlass,
  sharedRadius,
  staticRadius,
}: ChromeRadius & { variant: ChromeBlurVariant; color: string; isGlass: boolean }): ReactElement {
  const { theme } = useUniwind();
  const scheme = theme === 'dark' ? 'dark' : 'light';
  // What goes under the content: the screen's own background.
  const base = useCSSVariable('--color-spaces-surface-default') as string;

  // An animating radius reaches the native view on the UI thread, without a
  // React render per frame.
  const radiusProps = useAnimatedProps(() => ({
    cornerRadius: sharedRadius ? sharedRadius.get() : staticRadius,
  }));

  return (
    <AnimatedBlurSurface
      style={StyleSheet.absoluteFill}
      baseColor={base}
      tintColor={color}
      tintAlpha={isGlass ? GLASS_TINT_ALPHA : TINT_ALPHA[variant][scheme]}
      colorScheme={scheme}
      material={isGlass ? 'glass' : 'frost'}
      animatedProps={radiusProps}
    />
  );
}

/** Blur off: the surface's own colour, rounded like the surface it fills. */
function PlainChrome({
  color,
  sharedRadius,
  staticRadius,
}: ChromeRadius & { color: string }): ReactElement {
  const radiusAnimatedStyle = useAnimatedStyle(() => ({
    borderRadius: sharedRadius ? sharedRadius.get() : staticRadius,
  }));

  return (
    <Animated.View
      pointerEvents='none'
      style={[StyleSheet.absoluteFill, { backgroundColor: color }, radiusAnimatedStyle]}
    />
  );
}
