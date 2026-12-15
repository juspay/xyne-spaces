/** Floating trays: the tray card and rows, thread tool trays, scrim, tray shadow, nav bar gap. */

import { ICON_SIZE, RADIUS } from '@/src/design-system/tokens';

/**
 * The "+" tray (Figma "Plus tray"): a card floating over the screen and the
 * typing bar, radius 36, 8 inside its bottom edge. Figma's tray is 8 wider
 * than the bar on each side, so it hides the "+" and the send button
 * whatever the bottom inset; the conversation's bar sits 16 in, the tray 8. A 72
 * header (20 above, 16 below, 24 left, 16 right) holds the title and a 36
 * close plate with a 16 icon; under it, cards of rows 10 apart, 10 below the
 * header and 8 from the sides, radius 16 (the last one's bottom corners are
 * concentric with the tray's). A row is at least 54 tall, pads 16 / 11 and
 * puts 14 between a 20 icon, the words (2 apart) and a 16 chevron.
 */
export const TRAY_RADIUS = 36;
export const TRAY_SIDE_INSET = 8;
/** Above the screen bottom (Android keeps clear of its navigation bar). */
export const TRAY_BOTTOM_GAP = 22;
/** The least room left above the tray when its rows outgrow the screen and scroll. */
export const TRAY_TOP_GAP = 20;
export const TRAY_PADDING_BOTTOM = 8;
export const TRAY_HEADER_PADDING_TOP = 20;
export const TRAY_HEADER_PADDING_BOTTOM = 16;
export const TRAY_HEADER_PADDING_LEFT = 24;
export const TRAY_HEADER_PADDING_RIGHT = 16;
export const TRAY_HEADER_GAP = 8;
export const TRAY_CLOSE_SIZE = 36;
export const TRAY_CLOSE_ICON_SIZE = ICON_SIZE.sm;
export const TRAY_HEADER_HEIGHT =
  TRAY_HEADER_PADDING_TOP + TRAY_CLOSE_SIZE + TRAY_HEADER_PADDING_BOTTOM;
export const TRAY_BODY_PADDING_TOP = 10;
export const TRAY_BODY_PADDING_X = 8;
export const TRAY_SECTION_GAP = 10;
export const TRAY_SECTION_RADIUS = RADIUS['2xl'];
export const TRAY_LAST_SECTION_RADIUS = TRAY_RADIUS - TRAY_PADDING_BOTTOM;
export const TRAY_ROW_MIN_HEIGHT = 54;
export const TRAY_ROW_PADDING_X = 16;
export const TRAY_ROW_PADDING_Y = 11;
export const TRAY_ROW_GAP = 14;
export const TRAY_ROW_WORDS_GAP = 2;
export const TRAY_ICON_SIZE = ICON_SIZE.md;
export const TRAY_CHEVRON_SIZE = ICON_SIZE.sm;
/** The card slides up as the scrim fades in, and back. */
export const TRAY_MOTION_MS = 220;
/** A drag down past this distance, or flung faster than this (pt/s), closes the tray. */
export const TRAY_DISMISS_DISTANCE = 96;
export const TRAY_DISMISS_VELOCITY = 900;
/** How far a drag goes before it moves the tray instead of tapping a row. */
export const TRAY_DRAG_ACTIVATION = 8;

/**
 * Thread tool trays (call, context, tags; Figma draws none): the "+" tray's
 * card and rows, a 32 face or 20 icon leading, the shared check trailing,
 * 28 tall category pills 12 in and 8 apart. The body is a plain scroll view,
 * so at most 100 rows draw.
 */
export const TRAY_ROW_AVATAR_SIZE = 32;
export const TRAY_PILL_HEIGHT = 28;
export const TRAY_PILL_PADDING_X = 12;
export const TRAY_PILL_GAP = 8;
export const TRAY_PILL_ICON_SIZE = 12;
export const TRAY_NOTE_PADDING_X = 8;
export const TRAY_LIST_LIMIT = 100;
/** A tray's text field grows with its words to about four lines, then scrolls. */
export const TRAY_TEXT_FIELD_MAX_HEIGHT = 112;

/**
 * iOS floats the "+" tray over the home indicator by design; Android's
 * navigation bar takes taps, so there it ends at least this far above it.
 */
export const FLOATING_CARD_NAV_BAR_GAP = 8;

/** The 20% black behind the "+" tray and other trays. */
export const SCRIM_COLOR = 'rgba(0, 0, 0, 0.2)';
/**
 * Figma "Shadow / Tray": #12141C at 26%, 0 / 18, blur 50. The
 * "+" tray, the hold menu's reaction bar and its action card all float on it.
 */
export const TRAY_SHADOW = {
  shadowColor: '#12141C',
  shadowOpacity: 0.26,
  shadowOffset: { width: 0, height: 18 },
  shadowRadius: 50,
  elevation: 24,
} as const;
