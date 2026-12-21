import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  isSharedValue,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';

import { useGlassColors, type GlassKind } from '@/src/ui/glass-button/glass-colors';

/** How far the light shifts the lit copy: the top crescent's thickness. */
const TOP_SHIFT = 0.75;
/** And the opposite one, at the bottom. */
const BOTTOM_SHIFT = 1 / 3;
/** Raised glass's hairlines are finer, a touch finer still along the bottom. */
const RAISED_TOP_SHIFT = 0.4;
const RAISED_BOTTOM_SHIFT = 0.1;
/** The copies' borders: wider than either shift, so they cover all that the shift uncovers. */
const BAND = 1;
/**
 * The copies reach this far past the glass at the sides, where a vertical
 * shift leaves their edge on the glass's own: without it the two antialiased
 * edges leave a hairline down the sides, and the crescents read as a ring.
 */
const SIDE_OVERHANG = 0.5;

type GlassRimProps = {
  /** The corner radius of the glass it edges; a shared value for glass whose shape morphs. */
  radius: number | SharedValue<number>;
  /** The lit crescent's thickness, for glass that wants a finer edge than the default. */
  topShift?: number;
  /** The opposite crescent's. */
  bottomShift?: number;
  /** Which glass it edges; raised glass on a light page takes dark hairlines. */
  kind?: GlassKind;
};

/**
 * How the edge of a piece of glass catches the light from above: a crescent
 * along the top, lit, and a fainter one along the bottom, each the glass's
 * shape less a copy of it shifted along the light. They are thickest at the
 * top and the bottom and run out down the sides, so the edge reads as glass
 * catching light, not as a border.
 *
 * Drawn exactly so: inside the shape, each copy is a band hugging the shifted
 * shape from outside (a border whose inner edge is that shape), so what of the
 * glass the band covers is the glass less the copy. Nothing is measured, so it
 * follows a shape as it morphs. Lay it over the glass's fill, under its
 * content, filling the glass; it takes no touches.
 */
export function GlassRim({
  radius,
  kind = 'floating',
  topShift = kind === 'raised' ? RAISED_TOP_SHIFT : TOP_SHIFT,
  bottomShift = kind === 'raised' ? RAISED_BOTTOM_SHIFT : BOTTOM_SHIFT,
}: GlassRimProps): ReactElement {
  const { rimTop, rimBottom } = useGlassColors(kind);
  const shapeAnimatedStyle = useAnimatedStyle(() => ({
    borderRadius: isSharedValue<number>(radius) ? radius.get() : radius,
  }));
  // The band's outer corners are the shape's, grown by its width, so its inner
  // ones are the shape's own.
  const bandAnimatedStyle = useAnimatedStyle(() => ({
    borderRadius: (isSharedValue<number>(radius) ? radius.get() : radius) + BAND,
  }));
  const shape = typeof radius === 'number' ? { borderRadius: radius } : shapeAnimatedStyle;
  const band = typeof radius === 'number' ? { borderRadius: radius + BAND } : bandAnimatedStyle;
  return (
    <Animated.View pointerEvents='none' style={[styles.fill, styles.clip, shape]}>
      <Animated.View
        style={[styles.band, { borderColor: rimTop, transform: [{ translateY: topShift }] }, band]}
      />
      <Animated.View
        style={[
          styles.band,
          { borderColor: rimBottom, transform: [{ translateY: -bottomShift }] },
          band,
        ]}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  clip: { overflow: 'hidden' },
  band: {
    position: 'absolute',
    top: -BAND,
    right: -BAND - SIDE_OVERHANG,
    bottom: -BAND,
    left: -BAND - SIDE_OVERHANG,
    borderWidth: BAND,
  },
});
