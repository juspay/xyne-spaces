import { type ReactElement } from 'react';
import { processColor, type ColorValue, type ViewProps } from 'react-native';
import { requireNativeView } from 'expo';

export type NumberTextWeight = '400' | '500' | '600' | '700';

export type NumberTextProps = Omit<ViewProps, 'children'> & {
  /** The number shown. Whole numbers; anything else is truncated. */
  value: number;
  /**
   * Whether a change rolls. Default `true`. The first value never rolls — it
   * simply appears, as the count does when Telegram's selection header opens.
   */
  animated?: boolean;
  /** In dp (pt on iOS). Default 18, Telegram's selection count. */
  fontSize?: number;
  /** System font weight. Default `'500'`: Telegram's "bold" is medium. */
  fontWeight?: NumberTextWeight;
  color?: ColorValue;
  /**
   * Past this the number reads `max+`, as a badge caps at 99+. Going over it
   * rolls the `+` in as a new last character. Not in Telegram's view.
   */
  max?: number | undefined;
  /**
   * Centre the number in the view. A change of width then rolls every
   * character, not just the ones that changed, as Telegram does.
   */
  center?: boolean;
  /**
   * Show `#` before the number, as Telegram's `setAddNumber`: a 180ms roll
   * that travels 4dp rather than a full line, and runs the other way.
   */
  hashPrefix?: boolean;
};

type NativeNumberTextProps = Omit<NumberTextProps, 'fontWeight' | 'color'> & {
  fontWeight?: number | undefined;
  color?: ReturnType<typeof processColor> | undefined;
};

/**
 * The text the view shows for `value`, so a caller can lay out a stand-in
 * that reads exactly the same.
 */
export function formatNumberText(
  value: number,
  { max, hashPrefix = false }: { max?: number | undefined; hashPrefix?: boolean | undefined } = {},
): string {
  const whole = Math.trunc(value);
  const digits = max !== undefined && whole > max ? `${Math.trunc(max)}+` : String(whole);
  return hashPrefix ? `#${digits}` : digits;
}

const NativeNumberText = requireNativeView<NativeNumberTextProps>(
  'XyneNumberText',
  'XyneNumberTextView',
);

/**
 * A number that rolls the digits that change — Telegram's selection count.
 *
 * Going up, a changed digit falls a line and fades out while its replacement
 * drops in from above; going down, the reverse. Digits that stay the same do
 * not move. 150ms, accelerate-decelerate. Native on both platforms — a port of
 * Telegram's `NumberTextView` on Android, layer animations on iOS — so once
 * the value is set, the roll does not wait on JavaScript.
 *
 * Draws only the number; size the view yourself. The number is centred
 * vertically, and each digit travels a full line, so give the view the height
 * of the bar it sits in, as Telegram does, rather than the height of the text:
 * a view as short as the text cuts the roll off at its edges.
 */
export function NumberText({
  value,
  max,
  fontWeight,
  color,
  accessibilityLabel,
  ...props
}: NumberTextProps): ReactElement {
  return (
    <NativeNumberText
      accessible
      accessibilityRole='text'
      accessibilityLabel={
        accessibilityLabel ?? formatNumberText(value, { max, hashPrefix: props.hashPrefix })
      }
      {...props}
      value={Math.trunc(value)}
      max={max === undefined ? undefined : Math.trunc(max)}
      fontWeight={fontWeight === undefined ? undefined : Number(fontWeight)}
      color={color === undefined ? undefined : processColor(color)}
    />
  );
}
