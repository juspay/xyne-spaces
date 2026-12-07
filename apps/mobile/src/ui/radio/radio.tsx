import { useEffect, type ReactElement } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  interpolateColor,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useCSSVariable, useUniwind } from 'uniwind';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const DEFAULT_SIZE = 20;
const RESTING_COLOR = { light: '#B3B3B3', dark: '#606060' } as const;

const SELECT_TIMING = { duration: 200, easing: Easing.inOut(Easing.sin) };

const RING_WIDTH = 2;
/** How far in the ring's centre line sits from the edge, at rest; it draws in one more as it fills. */
const RING_INSET = 1;

export type RadioMarkProps = {
  checked: boolean;
  /** The ring's outer diameter. Default 20. */
  size?: number;
  /** The ring, and the fill while unchecked. */
  color?: string;
  /** The ring and the dot once checked. Default: the theme accent. */
  checkedColor?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * A radio's circle: a ring, with a dot inside once chosen.
 *
 * One progress runs 0 → 1 over 200ms, easing in and out, on the UI thread. In
 * its first half the ring fills in from its edge until it is a solid disc; in
 * its second the disc hollows back out to a dot while it turns the checked
 * colour. Unchecking plays it backwards, and a change part way turns round
 * from where it is. It appears in its state without animating. With Reduce
 * Motion on, it jumps.
 *
 * Purely visual: the row around it carries the press and the accessibility
 * state.
 */
function Mark({
  checked,
  size = DEFAULT_SIZE,
  color,
  checkedColor,
  style,
}: RadioMarkProps): ReactElement {
  const { theme } = useUniwind();
  const accent = useCSSVariable('--color-spaces-accent') as string;
  const resting = color ?? RESTING_COLOR[theme === 'dark' ? 'dark' : 'light'];
  const chosen = checkedColor ?? accent;

  const progress = useSharedValue(checked ? 1 : 0);

  useEffect(() => {
    progress.set(withTiming(checked ? 1 : 0, SELECT_TIMING));
  }, [checked, progress]);

  const side = size + 2;
  const centre = side / 2;
  const dot = size / 4;

  /** 0 → 1 → 0 across the change: how far the ring has filled in. */
  const ringProps = useAnimatedProps(() => {
    const p = progress.get();
    const filled = p <= 0.5 ? p / 0.5 : 2 - p / 0.5;
    return {
      r: size / 2 - (RING_INSET + filled),
      stroke: interpolateColor(p, [0.5, 1], [resting, chosen]),
    };
  });

  // The fill is a ring whose stroke covers it: first closing its hole until it
  // is a disc, then shrinking as a disc to the dot.
  const fillProps = useAnimatedProps(() => {
    const p = progress.get();
    const filled = p <= 0.5 ? p / 0.5 : 2 - p / 0.5;
    // Up to the ring's inner edge.
    const inner = size / 2 - (RING_INSET + filled) - RING_WIDTH / 2;
    const outer = p <= 0.5 ? inner : dot + (inner - dot) * filled;
    const hole = p <= 0.5 ? inner * (1 - filled) : 0;
    return {
      r: (outer + hole) / 2,
      strokeWidth: outer - hole,
      stroke: interpolateColor(p, [0.5, 1], [resting, chosen]),
      opacity: p > 0 ? 1 : 0,
    };
  });

  return (
    <View
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      accessibilityElementsHidden
      style={[{ width: side, height: side }, style]}
    >
      <Svg width={side} height={side}>
        <AnimatedCircle
          cx={centre}
          cy={centre}
          fill='none'
          strokeWidth={RING_WIDTH}
          animatedProps={ringProps}
        />
        <AnimatedCircle cx={centre} cy={centre} fill='none' animatedProps={fillProps} />
      </Svg>
    </View>
  );
}

export const Radio = { Mark };
