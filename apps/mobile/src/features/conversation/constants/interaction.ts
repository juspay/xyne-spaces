/** How conversation rows and controls feel: shadows, press feedback, touch targets, text scaling. */

import { OPACITY } from '@/src/design-system/tokens';

/** Figma "Shadow / Row": 0 / 1 blur 2 at 0x0F and 0 / 2 blur 6 at 0x09, #12141C. */
export const ROW_SHADOW =
  '0px 1px 2px 0px rgba(18, 20, 28, 0.06), 0px 2px 6px 0px rgba(18, 20, 28, 0.035)';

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
