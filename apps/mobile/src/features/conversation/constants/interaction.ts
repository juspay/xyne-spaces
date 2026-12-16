/** How conversation rows and controls feel: press feedback, touch targets, text scaling. */

import { OPACITY } from '@/src/design-system/tokens';

/**
 * Shared press feedback: a pressed row fades to this, as the message rows do.
 * Every pressable row in the conversation uses it.
 */
export const PRESSED_OPACITY = OPACITY.pressed;
/** How long a press is held before it counts as a hold, on a message row and the cards in it. */
export const LONG_PRESS_DELAY_MS = 300;

/** The least touch area a control gets (Apple's 44pt); smaller controls make it up with hit slop. */
export const MIN_TOUCH_TARGET = 44;
/**
 * The most a row of fixed height lets the system text size grow its words:
 * the row estimates and the thread hook count on those heights, so past this
 * the words would spill out of their row.
 */
export const FIXED_ROW_MAX_FONT_SCALE = 1.3;
