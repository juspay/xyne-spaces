import { type ReactElement } from 'react';
import { processColor, type ColorValue, type ViewProps } from 'react-native';
import { requireNativeView } from 'expo';

export type CheckboxMarkProps = Omit<ViewProps, 'children'> & {
  checked: boolean;
  /**
   * A dash in place of the check, for "some of these". Shown filled whatever
   * `checked` says. Default `false`.
   */
  indeterminate?: boolean;
  /**
   * Whether a change animates. Default `true`. The first state never
   * animates — a checkbox that appears checked is simply drawn checked.
   */
  animated?: boolean;
  /** The resting ring. */
  color?: ColorValue;
  /** The fill once checked. */
  checkedColor?: ColorValue;
  /** The check and the dash. */
  checkColor?: ColorValue;
  /**
   * Makes it a badge for an avatar's corner: no resting ring, and a ring of
   * this colour — the background around the avatar — sweeping in around it
   * as it checks, cutting it out of the picture. Give the view about a seventh
   * more than `size` for the ring.
   */
  cutoutColor?: ColorValue;
  /**
   * The box's side, in dp (pt on iOS). Default 20. Give the view two more
   * than this, so the edge's antialiasing is not clipped.
   */
  size?: number;
  /** Corners of the filled shape. Absent, the checkbox is a circle. */
  cornerRadius?: number;
};

type NativeCheckboxMarkProps = Omit<
  CheckboxMarkProps,
  'color' | 'checkedColor' | 'checkColor' | 'cutoutColor'
> & {
  color?: ReturnType<typeof processColor> | undefined;
  checkedColor?: ReturnType<typeof processColor> | undefined;
  checkColor?: ReturnType<typeof processColor> | undefined;
  cutoutColor?: ReturnType<typeof processColor> | undefined;
};

const NativeCheckboxMark = requireNativeView<NativeCheckboxMarkProps>(
  'XyneCheckbox',
  'XyneCheckboxView',
);

function nativeColor(color: ColorValue | undefined): ReturnType<typeof processColor> | undefined {
  return color === undefined ? undefined : processColor(color);
}

/**
 * The checkbox itself, drawn natively.
 *
 * Checking it brings the fill in from the edge until the shape is solid,
 * then draws the check, both arms growing out of its corner; unchecking plays
 * that backwards. 200ms, ease-out, run by the platform once `checked`
 * changes, so it never waits on JavaScript. Purely visual: the row around it
 * carries the touch and the accessibility state.
 */
export function CheckboxMark({
  color,
  checkedColor,
  checkColor,
  cutoutColor,
  ...props
}: CheckboxMarkProps): ReactElement {
  return (
    <NativeCheckboxMark
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      accessibilityElementsHidden
      {...props}
      color={nativeColor(color)}
      checkedColor={nativeColor(checkedColor)}
      checkColor={nativeColor(checkColor)}
      cutoutColor={nativeColor(cutoutColor)}
    />
  );
}
