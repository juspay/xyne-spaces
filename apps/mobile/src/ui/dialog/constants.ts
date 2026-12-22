import { Easing } from 'react-native-reanimated';

export const DIALOG_MAX_WIDTH = 360;
/** The least space kept between the card and each side of the screen. */
export const DIALOG_SIDE_MARGIN = 24;
export const DIALOG_RADIUS = 20;
export const DIALOG_PADDING_X = 24;
export const DIALOG_PADDING_TOP = 24;
/** Less than the top: the actions carry their own height. */
export const DIALOG_PADDING_BOTTOM = 12;

/**
 * The dim over the app, at full show: lighter in light, where a heavy dim
 * turns the whole screen grey, deeper in dark, where it has to read at all.
 */
export const DIALOG_DIM = { dark: 'rgba(0, 0, 0, 0.6)', light: 'rgba(0, 0, 0, 0.4)' } as const;

/**
 * How much of the card's own colour lies over the blur. In light the card is
 * solid: a white panel that lets colour through reads as smudged, not as
 * glass. In dark a little of the app shows through, softened.
 */
export const DIALOG_TINT_ALPHA = { dark: 0.9, light: 1 } as const;

export const DIALOG_SHOW = { duration: 220, easing: Easing.out(Easing.cubic) };
export const DIALOG_HIDE = { duration: 160, easing: Easing.in(Easing.quad) };
/** The card grows to full size from this as it fades in, and shrinks back to it as it goes. */
export const DIALOG_START_SCALE = 0.9;

export const DIALOG_ACTION_HEIGHT = 40;
/** A disabled action's label, faded. */
export const DIALOG_ACTION_DISABLED_OPACITY = 0.38;
/** The field's underline at rest, and thicker while it has focus. */
export const DIALOG_FIELD_UNDERLINE = { rest: 1, focused: 2 } as const;
