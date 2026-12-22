import { Easing } from 'react-native-reanimated';

export const DIALOG_MAX_WIDTH = 360;
/** The least space kept between the card and each side of the screen. */
export const DIALOG_SIDE_MARGIN = 24;
export const DIALOG_RADIUS = 20;
export const DIALOG_PADDING_X = 24;
export const DIALOG_PADDING_TOP = 24;
/** Less than the top: the actions carry their own height. */
export const DIALOG_PADDING_BOTTOM = 12;

/** The dim over the app, at full show. */
export const DIALOG_DIM = 'rgba(0, 0, 0, 0.5)';

/**
 * How much of the surface's own colour lies over the blur: in dark the app
 * shows through softly, in light the card is all but solid, where a
 * see-through panel reads as grey rather than as glass.
 */
export const DIALOG_TINT_ALPHA = { dark: 0.8, light: 0.985 } as const;

export const DIALOG_SHOW = { duration: 220, easing: Easing.out(Easing.cubic) };
export const DIALOG_HIDE = { duration: 160, easing: Easing.in(Easing.quad) };
/** The card grows to full size from this as it fades in, and shrinks back to it as it goes. */
export const DIALOG_START_SCALE = 0.9;

export const DIALOG_ACTION_HEIGHT = 40;
export const DIALOG_FIELD_UNDERLINE = 2;
