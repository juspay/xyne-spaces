import { useEffect, type ReactElement } from 'react';
import { View, type ColorValue, type LayoutChangeEvent, type ViewProps } from 'react-native';
import Animated, { useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Rect } from 'react-native-svg';

const AnimatedRect = Animated.createAnimatedComponent(Rect);

const DEFAULT_COLOR = '#F0716A';
const DEFAULT_STROKE_WIDTH = 2;
const DEFAULT_CORNER_RADIUS = 8;
const DEFAULT_GAP = 4;

/** Android's AccelerateDecelerateInterpolator, to the formula. */
function accelerateDecelerate(t: number): number {
  'worklet';
  return Math.cos((t + 1) * Math.PI) / 2 + 0.5;
}

const OUTLINE_TIMING = { duration: 250, easing: accelerateDecelerate };

export type SelectionOutlineProps = Omit<ViewProps, 'children'> & {
  selected: boolean;
  /**
   * Whether a change animates. Default `true`. The first `selected` never
   * animates — a thing that appears selected is simply drawn outlined.
   */
  animated?: boolean;
  color?: ColorValue;
  /** Default 2. */
  strokeWidth?: number;
  /** Of the border at rest, around the edge. Default 8. */
  cornerRadius?: number;
  /** How far inside the edge the border starts from as it arrives. Default 4. */
  gap?: number;
};

/**
 * A border that grows out around whatever is selected.
 *
 * One `progress` runs 0 → 1 to select and 1 → 0 to deselect, over 250ms on
 * an accelerate-decelerate curve. The stroke fades in with it while its
 * rectangle moves out from `gap` inside the view's edge to the edge itself,
 * so the border arrives from just around the thing it frames rather than
 * popping on. Deselecting plays it back. A change mid-way turns around from
 * where it is, for the full duration. All of it runs on the UI thread.
 *
 * Drawn as an SVG rect stroked on its centre line, as a canvas draws it, so
 * the corner radius is the stroke's middle, not its outer edge.
 *
 * Lay it over the selectable thing, as large as it plus `gap` on each side.
 * It only draws: touches pass through to what is under it.
 */
export function SelectionOutline({
  selected,
  animated = true,
  color = DEFAULT_COLOR,
  strokeWidth = DEFAULT_STROKE_WIDTH,
  cornerRadius = DEFAULT_CORNER_RADIUS,
  gap = DEFAULT_GAP,
  onLayout,
  ...props
}: SelectionOutlineProps): ReactElement {
  const progress = useSharedValue(selected ? 1 : 0);
  const width = useSharedValue(0);
  const height = useSharedValue(0);

  useEffect(() => {
    const target = selected ? 1 : 0;
    progress.set(animated ? withTiming(target, OUTLINE_TIMING) : target);
  }, [animated, progress, selected]);

  const rectProps = useAnimatedProps(() => {
    const p = progress.get();
    const inset = strokeWidth / 2 + gap * (1 - p);
    return {
      x: inset,
      y: inset,
      width: Math.max(0, width.get() - inset * 2),
      height: Math.max(0, height.get() - inset * 2),
      strokeOpacity: p,
    };
  });

  const measure = (event: LayoutChangeEvent): void => {
    width.set(event.nativeEvent.layout.width);
    height.set(event.nativeEvent.layout.height);
    onLayout?.(event);
  };

  return (
    <View
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      accessibilityElementsHidden
      {...props}
      onLayout={measure}
    >
      <Svg width='100%' height='100%'>
        <AnimatedRect
          animatedProps={rectProps}
          rx={cornerRadius}
          ry={cornerRadius}
          fill='none'
          stroke={color}
          strokeWidth={strokeWidth}
        />
      </Svg>
    </View>
  );
}
