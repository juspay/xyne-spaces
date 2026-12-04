import { useEffect, useRef, type ReactElement } from 'react';
import {
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';

import { formatNumberText, NumberText, type NumberTextWeight } from '@/modules/xyne-number-text';

export type RollingCountProps = {
  count: number;
  /** Past this the count reads `max+`. Badges cap at 99, as `formatCountLabel` does. */
  max?: number;
  fontSize: number;
  fontWeight: NumberTextWeight;
  /** A resolved colour; the native text cannot read a class name. */
  color: string;
  /** Default `true`, as for `Text`: the count grows with the system font size. */
  allowFontScaling?: boolean;
  /**
   * What the count belongs to. A change of it shows the new count without a
   * roll: a recycled row now counting another conversation has not changed
   * its count, it has changed what it counts.
   */
  resetKey?: unknown;
  /**
   * Where the number sits in its box. Default `'center'`, for a badge.
   * Centred, a change of width moves every digit sideways, so every digit
   * rolls (10 → 11 rolls both: a 1 is narrower than a 0). `'start'` keeps
   * the digits before a change where they are, so only the ones that change
   * roll: use it for a count in a line of text.
   */
  align?: 'center' | 'start';
  /** The box the count sits in — a badge's shape and fill, or nothing. */
  style?: StyleProp<ViewStyle>;
  className?: string;
  onLayout?: ViewProps['onLayout'];
  pointerEvents?: ViewProps['pointerEvents'];
};

/**
 * A count that rolls its changed digits, Telegram's way — `NumberText` laid
 * out in place of a `Text`.
 *
 * The box sizes itself as before, from an invisible `Text` of the same string,
 * so a badge is as wide as it always was; the native number is laid over the
 * whole box and centred in it. The box clips: Telegram's count has a toolbar's
 * height to roll in, a badge has a few points, and a digit that rolled out of
 * its badge would hang beside it.
 */
export function RollingCount({
  count,
  max,
  fontSize,
  fontWeight,
  color,
  allowFontScaling = true,
  resetKey,
  align = 'center',
  style,
  className,
  onLayout,
  pointerEvents,
}: RollingCountProps): ReactElement {
  const { fontScale } = useWindowDimensions();

  // Read at render, updated after commit: whether the count still belongs to
  // the same thing as when it last rendered.
  const shownKey = useRef(resetKey);
  const animated = shownKey.current === resetKey;
  useEffect(() => {
    shownKey.current = resetKey;
  }, [resetKey]);

  const label = formatNumberText(count, { max });

  return (
    <View
      style={[styles.box, style]}
      {...(className === undefined ? {} : { className })}
      {...(onLayout === undefined ? {} : { onLayout })}
      {...(pointerEvents === undefined ? {} : { pointerEvents })}
    >
      <Text
        numberOfLines={1}
        allowFontScaling={allowFontScaling}
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
        style={[styles.standIn, { fontSize, fontWeight }]}
      >
        {label}
      </Text>
      <NumberText
        pointerEvents='none'
        style={StyleSheet.absoluteFill}
        center={align === 'center'}
        value={count}
        max={max}
        animated={animated}
        fontSize={allowFontScaling ? fontSize * fontScale : fontSize}
        fontWeight={fontWeight}
        color={color}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    overflow: 'hidden',
  },
  standIn: {
    opacity: 0,
  },
});
