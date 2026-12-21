import { ICON_SIZE, RADIUS } from '@/src/design-system/tokens';

/** Corner radius of the open menu. It starts as the trigger's own, a circle. */
export const MENU_RADIUS = RADIUS['3xl'];

export const MENU_MIN_WIDTH = 196;
export const MENU_PADDING_Y = 5;

/** The menu keeps this far from the screen's sides and top. */
export const MENU_SCREEN_MARGIN = 8;
/** …and this far above the bottom inset. */
export const MENU_BOTTOM_MARGIN = 16;

export const MENU_ITEM_HEIGHT = 48;
export const MENU_ITEM_PADDING_X = 18;
export const MENU_ITEM_ICON_SIZE = ICON_SIZE.lg;
/** Icon to label: the label starts 43dp into the row's content. */
export const MENU_ITEM_ICON_GAP = 19;
export const MENU_SEPARATOR_HEIGHT = 8;

/** The dim over the screen behind an open menu, at its strongest. */
export const MENU_DIM_OPACITY = 0x1a / 255;

/** Holding the trigger this long opens the menu for a drag-to-select. */
export const MENU_LONG_PRESS_MS = 400;

/*
 * The morph. Times are in seconds, on one clock per open or close.
 *
 * Opening, the width and height each follow a damped spring's step response:
 * the width leads, the height starts 20ms later, and both overshoot a little
 * (about 2% and 1.5%) before they settle. Closing, both pour back on a
 * smoothstep, the width a touch faster, and the trigger then settles with a
 * small squash.
 */
export const OPEN_WIDTH_SPRING = { damping: 0.78, period: 0.3 } as const;
export const OPEN_HEIGHT_SPRING = { damping: 0.8, period: 0.34 } as const;
export const OPEN_HEIGHT_DELAY = 0.02;
/** By now both springs are within a hair of 1; the clock stops and they snap to it. */
export const OPEN_SETTLE = 0.7;

export const CLOSE_WIDTH = 0.17;
export const CLOSE_HEIGHT = 0.2;
export const CLOSE_WOBBLE = { amplitude: 0.07, decay: 0.11, period: 0.17, settle: 0.45 } as const;

/** The trigger's icon fades and shrinks this much of the way in; out more slowly, so it returns last. */
export const ICON_FADE_OPEN = 0.3;
export const ICON_FADE_CLOSE = 0.7;
/** It shrinks by this much over the first `ICON_FADE_OPEN` of the morph, either way. */
export const ICON_SHRINK = 0.15;
/** Over a trigger with no glass of its own, the menu's glass fades in over this much of the morph. */
export const GLASS_FADE_IN = 0.25;
/**
 * A new blur draws flat for its first frame or two. The real trigger stays
 * under the menu this long (seconds) on an open from rest, until the menu's
 * glass has drawn, so the hand-over never shows a flat frame.
 */
export const GLASS_HANDOFF = 0.034;
/** The settle's squash stretches the width by this share of what it takes off the height. */
export const WOBBLE_WIDTH_SHARE = 0.5;

/** The rows fade in over this part of the morph, and out over the second. */
export const CONTENT_FADE_OPEN = [0.25, 0.75] as const;
export const CONTENT_FADE_CLOSE = [0.5, 0.95] as const;
/** The rows ride the menu's width, but never shrink below this. */
export const CONTENT_MIN_SCALE = 0.3;
