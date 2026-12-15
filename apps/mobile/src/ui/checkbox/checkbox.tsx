import { useEffect, type ReactElement } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Line } from 'react-native-svg';
import { useCSSVariable, useUniwind } from 'uniwind';

import { white } from '@/src/design-system';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedLine = Animated.createAnimatedComponent(Line);

const DEFAULT_SIZE = 20;
const RESTING_COLOR = { light: '#B3B3B3', dark: '#606060' } as const;

const CHECK_TIMING = { duration: 200, easing: Easing.bezier(0, 0, 0.58, 1) };

/** The resting ring: 1.5 wide, its centre line 1.5 in from the edge. */
const RING_WIDTH = 1.5;
const RING_INSET = 1.5;
/** The fill stops half a point short of the edge, just covering the ring. */
const FILL_INSET = 0.5;

/** The tick is drawn on a 21-unit square, scaled to the size. */
const ARTWORK = 21;
const TICK_WIDTH = 1.9;
/** The tick's corner, a little left of and below the middle. */
const TICK_CORNER = { x: 9, y: 14.5 };
/** Each arm leaves the corner at 45°: 4 units up to the left, 9 up to the right. */
const SHORT_ARM = 4;
const LONG_ARM = 9;

/** The badge's ring, in the same units: 3 wide, centred just inside the edge. */
const CUTOUT_WIDTH = 3;
const CUTOUT_INSET = 0.2;
/** Three quarters round: the quarter facing away from the avatar has nothing to cut. */
const CUTOUT_SWEEP = 0.75;
/** How much wider than its box a badge's view is, so its ring isn't clipped: 24 for 21. */
const CUTOUT_VIEW_RATIO = 24 / 21;

export type CheckboxProps = {
  checked: boolean;
  /** The box's side. Default 20. */
  size?: number;
  /** The resting ring. */
  color?: string;
  /** The fill once checked. Default: the theme accent. */
  checkedColor?: string;
  /** The tick. Default: the accent's foreground. */
  checkColor?: string;
  /**
   * Makes it a badge on an avatar's corner: no resting ring, and a ring of
   * this colour — the background around the avatar — sweeping in around it as
   * it checks, cutting it out of the picture. Unchecked, it draws nothing.
   */
  cutoutColor?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * A round checkbox that fills in from its edge, then draws its tick.
 *
 * One progress runs 0 → 1 over 200ms, ease-out, on the UI thread. In its first
 * half the fill closes in from the edge until the circle is solid; in its
 * second both arms of the tick grow out of their corner. Unchecking plays it
 * backwards, and a change part way turns round from where it is. It appears
 * in its state without animating, so a recycled row's badge is simply drawn.
 * With Reduce Motion on, it jumps.
 *
 * Purely visual: the row around it carries the press and the accessibility
 * state.
 */
export function Checkbox({
  checked,
  size = DEFAULT_SIZE,
  color,
  checkedColor,
  checkColor,
  cutoutColor,
  style,
}: CheckboxProps): ReactElement {
  const { theme } = useUniwind();
  const accent = useCSSVariable('--color-spaces-accent') as string;
  const onAccent =
    (useCSSVariable('--color-spaces-accent-foreground') as string | undefined) ?? white[100];

  const progress = useSharedValue(checked ? 1 : 0);

  useEffect(() => {
    progress.set(withTiming(checked ? 1 : 0, CHECK_TIMING));
  }, [checked, progress]);

  const isBadge = cutoutColor !== undefined;
  const side = isBadge ? Math.ceil(size * CUTOUT_VIEW_RATIO) : size + 2;
  const centre = side / 2;
  const unit = size / ARTWORK;
  const fillRadius = size / 2 - FILL_INSET;

  // The fill is a ring whose hole closes: its stroke thickens inwards from
  // the edge until it covers the whole circle.
  const fillProps = useAnimatedProps(() => {
    const fill = Math.min(1, progress.get() / 0.5);
    const hole = fillRadius * (1 - fill);
    return {
      r: (fillRadius + hole) / 2,
      strokeWidth: fillRadius - hole,
      opacity: fill > 0 ? 1 : 0,
    };
  });

  // Each arm is a dash the length of the arm, slid along it to show as much
  // as has been drawn, from the corner out.
  const shortArmLength = SHORT_ARM * unit;
  const longArmLength = LONG_ARM * unit;
  const shortArmProps = useAnimatedProps(() => {
    const tick = Math.max(0, (progress.get() - 0.5) / 0.5);
    return { strokeDashoffset: shortArmLength * (1 - tick), opacity: tick > 0 ? 1 : 0 };
  });
  const longArmProps = useAnimatedProps(() => {
    const tick = Math.max(0, (progress.get() - 0.5) / 0.5);
    return { strokeDashoffset: longArmLength * (1 - tick), opacity: tick > 0 ? 1 : 0 };
  });

  const cutoutRadius = size / 2 - CUTOUT_INSET * unit;
  const cutoutLength = 2 * Math.PI * cutoutRadius;
  // From the bottom, clockwise, fading in as it sweeps.
  const cutoutProps = useAnimatedProps(() => ({
    strokeDashoffset: cutoutLength * (1 - CUTOUT_SWEEP * progress.get()),
    strokeOpacity: progress.get(),
  }));

  // The tick's artwork is laid in the box, which sits centred in the view.
  const boxLeft = centre - size / 2;
  const corner = { x: boxLeft + TICK_CORNER.x * unit, y: boxLeft + TICK_CORNER.y * unit };
  const shortRun = shortArmLength / Math.SQRT2;
  const longRun = longArmLength / Math.SQRT2;

  return (
    <View
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      accessibilityElementsHidden
      style={[{ width: side, height: side }, style]}
    >
      <Svg width={side} height={side}>
        {isBadge ? (
          <AnimatedCircle
            cx={centre}
            cy={centre}
            r={cutoutRadius}
            fill='none'
            stroke={cutoutColor}
            strokeWidth={CUTOUT_WIDTH * unit}
            strokeDasharray={[cutoutLength, cutoutLength]}
            rotation={90}
            originX={centre}
            originY={centre}
            animatedProps={cutoutProps}
          />
        ) : (
          <Circle
            cx={centre}
            cy={centre}
            r={size / 2 - RING_INSET}
            fill='none'
            stroke={color ?? RESTING_COLOR[theme === 'dark' ? 'dark' : 'light']}
            strokeWidth={RING_WIDTH}
          />
        )}
        <AnimatedCircle
          cx={centre}
          cy={centre}
          fill='none'
          stroke={checkedColor ?? accent}
          animatedProps={fillProps}
        />
        <AnimatedLine
          x1={corner.x}
          y1={corner.y}
          x2={corner.x - shortRun}
          y2={corner.y - shortRun}
          stroke={checkColor ?? onAccent}
          strokeWidth={TICK_WIDTH * unit}
          strokeLinecap='round'
          strokeDasharray={[shortArmLength, shortArmLength]}
          animatedProps={shortArmProps}
        />
        <AnimatedLine
          x1={corner.x}
          y1={corner.y}
          x2={corner.x + longRun}
          y2={corner.y - longRun}
          stroke={checkColor ?? onAccent}
          strokeWidth={TICK_WIDTH * unit}
          strokeLinecap='round'
          strokeDasharray={[longArmLength, longArmLength]}
          animatedProps={longArmProps}
        />
      </Svg>
    </View>
  );
}
