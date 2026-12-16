import { useEffect, useState, type ReactElement } from 'react';
import { StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { DURATION } from '@/src/design-system';

const ROLL_TIMING = { duration: DURATION.fast, easing: Easing.inOut(Easing.sin) };

type Direction = 1 | -1;

export type RollingCountProps = {
  count: number;
  /** Past this the count reads `max+`, as a badge caps at 99+. */
  max?: number;
  /** The text's look: size, weight, colour. It scales with the system font size, as any `Text`. */
  style?: StyleProp<TextStyle>;
  /**
   * Whether it is read out as the count on its own. Default `true`. Turn it
   * off where an enclosing view already reads the count in a sentence, so
   * it isn't read twice.
   */
  accessible?: boolean;
};

/** The text shown for `count`. */
export function formatRollingCount(count: number, max?: number): string {
  const whole = Math.trunc(count);
  return max !== undefined && whole > max ? `${Math.trunc(max)}+` : String(whole);
}

/**
 * A count that rolls only the digits that change.
 *
 * Going up, a changed digit drops out downwards as its replacement drops in
 * from above; going down, they rise. Digits that stay the same don't move.
 * `DURATION.fast`, easing in and out, on the UI thread. The count appears without
 * rolling, and with Reduce Motion on, it changes in place.
 *
 * Laid out from its start, so a digit keeps its place while those after it
 * change. The box clips, so a digit only rolls within its own line.
 */
export function RollingCount({
  count,
  max,
  style,
  accessible = true,
}: RollingCountProps): ReactElement {
  const label = formatRollingCount(count, max);

  // Which way the last change went, and how many places the count has had:
  // a place it no longer needs rolls its digit out rather than dropping it.
  const [shown, setShown] = useState({ count, direction: 1 as Direction, places: label.length });
  if (count !== shown.count || label.length > shown.places) {
    setShown({
      count,
      direction: count >= shown.count ? 1 : -1,
      places: Math.max(shown.places, label.length),
    });
  }

  const places = Array.from({ length: shown.places }, (_, index) => label[index] ?? '');

  return (
    <View
      style={styles.box}
      accessible={accessible}
      {...(accessible
        ? { accessibilityRole: 'text' as const, accessibilityLabel: label }
        : { importantForAccessibility: 'no-hide-descendants' as const })}
    >
      {places.map((character, index) => (
        <Place
          // By position from the start: the place, not the digit, is what rolls.
          key={index}
          character={character}
          direction={shown.direction}
          style={style}
        />
      ))}
    </View>
  );
}

/**
 * One position of the count. When its character changes, the old one rolls
 * out and the new one rolls in; each change restarts the roll from the
 * current character.
 */
function Place({
  character,
  direction,
  style,
}: {
  character: string;
  direction: Direction;
  style: StyleProp<TextStyle>;
}): ReactElement {
  const [roll, setRoll] = useState({ current: character, previous: '', turn: 0 });
  if (character !== roll.current) {
    setRoll({ current: character, previous: roll.current, turn: roll.turn + 1 });
  }

  const progress = useSharedValue(1);
  const [lineHeight, setLineHeight] = useState(0);

  useEffect(() => {
    if (roll.turn === 0) return;
    progress.set(0);
    progress.set(withTiming(1, ROLL_TIMING));
  }, [progress, roll.turn]);

  return (
    <View onLayout={event => setLineHeight(event.nativeEvent.layout.height)}>
      <RollingText progress={progress} travel={-direction * lineHeight} entering style={style}>
        {roll.current}
      </RollingText>
      {roll.previous !== '' ? (
        <RollingText
          progress={progress}
          travel={direction * lineHeight}
          entering={false}
          style={[style, styles.leaving]}
        >
          {roll.previous}
        </RollingText>
      ) : null}
    </View>
  );
}

/**
 * The character arriving (from `travel` to its place, fading in) or leaving
 * (from its place to `travel`, fading out).
 */
function RollingText({
  progress,
  travel,
  entering,
  style,
  children,
}: {
  progress: SharedValue<number>;
  travel: number;
  entering: boolean;
  style: StyleProp<TextStyle>;
  children: string;
}): ReactElement {
  const rollAnimatedStyle = useAnimatedStyle(() => {
    const p = progress.get();
    const away = entering ? 1 - p : p;
    return { opacity: 1 - away, transform: [{ translateY: travel * away }] };
  });

  return (
    <Animated.Text numberOfLines={1} style={[style, rollAnimatedStyle]}>
      {children}
    </Animated.Text>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
  leaving: {
    position: 'absolute',
    top: 0,
    left: 0,
  },
});
