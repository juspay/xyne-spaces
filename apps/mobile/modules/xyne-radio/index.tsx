import { type ReactElement } from 'react';
import { processColor, type ColorValue, type ViewProps } from 'react-native';
import { requireNativeView } from 'expo';

export type RadioMarkProps = Omit<ViewProps, 'children'> & {
  checked: boolean;
  /**
   * Whether a change animates. Default `true`. The first `checked` never
   * animates — a radio that appears selected is simply drawn selected.
   */
  animated?: boolean;
  /** The ring, and the fill while unchecked. */
  color?: ColorValue;
  /** The ring and dot once checked. */
  checkedColor?: ColorValue;
  /**
   * The ring's outer diameter, in dp (pt on iOS). Default 20. Give the view
   * two more than this, so the ring's antialiased edge is not clipped.
   */
  size?: number;
};

type NativeRadioMarkProps = Omit<RadioMarkProps, 'color' | 'checkedColor'> & {
  color?: ReturnType<typeof processColor> | undefined;
  checkedColor?: ReturnType<typeof processColor> | undefined;
};

const NativeRadioMark = requireNativeView<NativeRadioMarkProps>('XyneRadio', 'XyneRadioView');

/**
 * The radio's circle, drawn natively.
 *
 * Checking it fills the ring in from its edge until it is a solid disc, then
 * hollows the disc back out to a dot while the colour turns to `checkedColor`;
 * unchecking plays that backwards. 200ms, accelerate-decelerate, run by the
 * platform's animator once `checked` changes, so it never waits on
 * JavaScript. Purely visual: the row around it carries the touch and the
 * accessibility state.
 */
export function RadioMark({ color, checkedColor, ...props }: RadioMarkProps): ReactElement {
  return (
    <NativeRadioMark
      pointerEvents='none'
      importantForAccessibility='no-hide-descendants'
      accessibilityElementsHidden
      {...props}
      color={color === undefined ? undefined : processColor(color)}
      checkedColor={checkedColor === undefined ? undefined : processColor(checkedColor)}
    />
  );
}
