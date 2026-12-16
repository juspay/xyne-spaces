import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useCSSVariable } from 'uniwind';

import { DURATION, FONTS, TEXT_STYLE, cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

import {
  WHEEL_HEIGHT,
  WHEEL_LINE_WIDTH,
  WHEEL_RENDER_MARGIN,
  WHEEL_ROW_HEIGHT,
  landingFor,
  rowCentreY,
  rowVisualAt,
} from './geometry';

/** Coming to rest on a row, and the end of a fling: its power matches `landingFor`'s. */
const SETTLE_EASING = Easing.out(Easing.cubic);
const FLING_EASING = Easing.out(Easing.poly(4));
const STEP_DURATION = DURATION.slow;

/** The tick for a row passing the lines; on the JS thread, where haptics live. */
const tick = (): void => {
  void haptics.selection();
};

type WheelPickerProps = {
  /** The wheels, side by side: `WheelPicker.Column`s. */
  children: ReactNode;
};

/**
 * Rolling wheels for picking from lists, such as a date's day, month and year.
 * Each wheel flings and settles on a row, with a tick of haptics per row it
 * passes; two accent lines across all of them mark the picked row.
 *
 * ```tsx
 * <WheelPicker>
 *   <WheelPicker.Column items={days} value={day} onValueChange={setDay} flex={1} />
 *   <WheelPicker.Column items={months} value={month} onValueChange={setMonth} flex={2} />
 * </WheelPicker>
 * ```
 */
function WheelPickerRoot({ children }: WheelPickerProps): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <View style={styles.root}>
      {children}
      <View
        pointerEvents='none'
        style={[styles.line, styles.lineTop, { backgroundColor: accent }]}
      />
      <View
        pointerEvents='none'
        style={[styles.line, styles.lineBottom, { backgroundColor: accent }]}
      />
    </View>
  );
}

type WheelColumnProps = {
  /** Every row's label, top to bottom. */
  items: readonly string[];
  /** The picked row. Changing it moves the wheel there. */
  value: number;
  /** Called once the wheel comes to rest on a row the user moved it to. */
  onValueChange: (index: number) => void;
  /** The column's share of the width. */
  flex?: number;
  /** Nudges the labels sideways, to close up the gap between columns. */
  textOffset?: number;
  accessibilityLabel: string;
};

/** One wheel of a `WheelPicker`. */
function WheelColumn({
  items,
  value,
  onValueChange,
  flex = 1,
  textOffset = 0,
  accessibilityLabel,
}: WheelColumnProps): ReactElement {
  const lastIndex = items.length - 1;
  /** How far the wheel has turned, in px: row `i` is picked at `i * WHEEL_ROW_HEIGHT`. */
  const offset = useSharedValue(value * WHEEL_ROW_HEIGHT);
  /** The row the wheel last came to rest on, or is heading to. */
  const target = useSharedValue(value);
  const lastIndexShared = useSharedValue(lastIndex);

  useEffect(() => {
    lastIndexShared.set(lastIndex);
  }, [lastIndex, lastIndexShared]);

  // Moved from outside (a shorter month, a reset): go there, unless already headed there.
  useEffect(() => {
    if (target.get() === value) return;
    target.set(value);
    offset.set(
      withTiming(value * WHEEL_ROW_HEIGHT, { duration: STEP_DURATION, easing: SETTLE_EASING }),
    );
  }, [offset, target, value]);

  const gesture = useMemo(() => {
    /** Turns the wheel to row `index`, and reports the row once it gets there. */
    const runTo = (index: number, duration: number, fling: boolean): void => {
      'worklet';
      target.set(index);
      offset.set(
        withTiming(
          index * WHEEL_ROW_HEIGHT,
          { duration, easing: fling ? FLING_EASING : SETTLE_EASING },
          finished => {
            if (finished) scheduleOnRN(onValueChange, index);
          },
        ),
      );
    };

    /** Runs the wheel to rest from where it is, carrying `velocity` (px/s). */
    const settle = (velocity: number): void => {
      'worklet';
      const landing = landingFor(offset.get(), velocity, lastIndexShared.get());
      runTo(landing.index, landing.duration, landing.fling);
    };

    const pan = Gesture.Pan()
      .onBegin(() => {
        // Catches a spinning wheel where it is.
        cancelAnimation(offset);
      })
      .onChange(event => {
        const max = lastIndexShared.get() * WHEEL_ROW_HEIGHT;
        offset.set(Math.min(Math.max(offset.get() - event.changeY, 0), max));
      })
      .onEnd(event => {
        settle(-event.velocityY);
      })
      .onFinalize((_event, success) => {
        // A touch that never became a drag still stopped the wheel; put it on a row.
        if (!success) settle(0);
      });

    // A tap above or below the lines steps to the row tapped.
    const tap = Gesture.Tap().onEnd(event => {
      const rows = Math.round((event.y - WHEEL_HEIGHT / 2) / WHEEL_ROW_HEIGHT);
      if (rows === 0) return;
      const from = Math.round(offset.get() / WHEEL_ROW_HEIGHT);
      runTo(Math.min(Math.max(from + rows, 0), lastIndexShared.get()), STEP_DURATION, false);
    });

    return Gesture.Race(pan, tap);
  }, [lastIndexShared, offset, onValueChange, target]);

  // A light tick for every row that passes the lines.
  useAnimatedReaction(
    () => Math.round(offset.get() / WHEEL_ROW_HEIGHT),
    (row, previous) => {
      if (previous === null || row === previous) return;
      scheduleOnRN(tick);
    },
  );

  const step = (by: number): void => {
    const index = Math.min(Math.max(value + by, 0), lastIndex);
    if (index !== value) onValueChange(index);
  };

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[styles.column, { flex }]}
        accessible
        accessibilityRole='adjustable'
        accessibilityLabel={accessibilityLabel}
        accessibilityValue={{ text: items[value] ?? '' }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => step(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
      >
        <WheelRows items={items} offset={offset} initialIndex={value} textOffset={textOffset} />
      </Animated.View>
    </GestureDetector>
  );
}

type WheelRowsProps = {
  items: readonly string[];
  offset: SharedValue<number>;
  initialIndex: number;
  textOffset: number;
};

/**
 * The rows near the picked one. Kept apart from the column, so that following
 * the wheel re-renders only this and never the gesture's owner mid-gesture.
 */
function WheelRows({ items, offset, initialIndex, textOffset }: WheelRowsProps): ReactElement {
  const [centre, setCentre] = useState(initialIndex);

  // Follows the wheel a row at a time, not a frame at a time.
  useAnimatedReaction(
    () => Math.round(offset.get() / WHEEL_ROW_HEIGHT),
    (row, previous) => {
      if (row !== previous) scheduleOnRN(setCentre, row);
    },
  );

  const first = Math.max(centre - WHEEL_RENDER_MARGIN, 0);
  const last = Math.min(centre + WHEEL_RENDER_MARGIN, items.length - 1);
  const rows: ReactElement[] = [];
  for (let index = first; index <= last; index++) {
    rows.push(
      <WheelRow
        key={index}
        index={index}
        label={items[index] ?? ''}
        offset={offset}
        textOffset={textOffset}
      />,
    );
  }
  return <>{rows}</>;
}

type WheelRowProps = {
  index: number;
  label: string;
  offset: SharedValue<number>;
  textOffset: number;
};

function WheelRow({ index, label, offset, textOffset }: WheelRowProps): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;

  const rowAnimatedStyle = useAnimatedStyle(() => {
    const centreY = rowCentreY(index, offset.get());
    // Off the wheel: hidden, and the same style every frame, so nothing is sent.
    if (centreY < -WHEEL_ROW_HEIGHT || centreY > WHEEL_HEIGHT + WHEEL_ROW_HEIGHT) {
      return { opacity: 0 };
    }
    const visual = rowVisualAt(centreY);
    return {
      opacity: visual.opacity,
      transform: [
        { translateY: centreY - WHEEL_ROW_HEIGHT / 2 + visual.translateY },
        { scaleX: visual.scaleX },
        { scaleY: visual.scaleY },
      ],
    };
  });

  return (
    <Animated.View
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      style={[styles.row, rowAnimatedStyle]}
    >
      <Text
        numberOfLines={1}
        style={[styles.label, { color: foreground, transform: [{ translateX: textOffset }] }]}
      >
        {label}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    height: WHEEL_HEIGHT,
    flexDirection: 'row',
  },
  column: {
    height: WHEEL_HEIGHT,
    overflow: 'hidden',
  },
  row: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: WHEEL_ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    ...TEXT_STYLE.h3,
    fontFamily: FONTS.normal,
  },
  line: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: WHEEL_LINE_WIDTH,
  },
  lineTop: {
    top: (WHEEL_HEIGHT - WHEEL_ROW_HEIGHT) / 2,
  },
  lineBottom: {
    top: (WHEEL_HEIGHT + WHEEL_ROW_HEIGHT) / 2 - WHEEL_LINE_WIDTH,
  },
});

export { WheelColumn, WheelPickerRoot };
