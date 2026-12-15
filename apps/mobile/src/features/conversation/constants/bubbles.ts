/** Parked thread bubbles: bubble, list, edge tab, close target, answer toast. */

import { ICON_SIZE, RADIUS, blue, orange, purple } from '@/src/design-system/tokens';

/**
 * Parked threads (Figma "Bubbles · park a thread"): a 58 bubble, radius 20,
 * landing 14 from the right edge and 120 from the top; letting go snaps it 14
 * from the nearer side.
 */
export const BUBBLE_SIZE = 58;
export const BUBBLE_RADIUS = 20;
export const BUBBLE_EDGE_INSET = 14;
/** Where a first bubble lands: below the screen headers and Activity's filter chips. */
export const BUBBLE_LAND_TOP = 200;
/** Settled low, it stays this far above the screen bottom, clear of the typing bar. */
export const BUBBLE_BOTTOM_CLEARANCE = 112;
/** With the keyboard up, the bubble keeps this far above it, clear of the composer. */
export const BUBBLE_KEYBOARD_CLEARANCE = 72;
/** Figma "Shadow / Float": 0 / 1 blur 3 at 7% and 0 / 6 blur 18 at 10%, #12141C. */
export const BUBBLE_SHADOW =
  '0px 1px 3px 0px rgba(18, 20, 28, 0.07), 0px 6px 18px 0px rgba(18, 20, 28, 0.1)';
/** Its settle and its snap to a side. */
export const BUBBLE_SPRING = { damping: 24, stiffness: 260 } as const;
/** A fling adds this many seconds of its speed before the nearer side is picked. */
export const BUBBLE_FLING_PROJECTION = 0.1;
/** Held this long, the close target appears without a drag. */
export const BUBBLE_HOLD_MS = 380;
/** A second tap this soon after opening a thread does nothing, so two thread screens are never pushed. */
export const BUBBLE_OPEN_GUARD_MS = 800;
/** Pushed this far past a side edge, it tucks away into a tab. */
export const BUBBLE_TUCK_DISTANCE = 36;
/** Each card behind sits 10 further along than the one ahead; at most six trail a drag. */
export const BUBBLE_BEHIND_STEP = 10;
export const BUBBLE_BEHIND_MAX = 6;
/**
 * The most threads parked at once. Parking a seventh lets the least recently
 * parked one go: the back of the stack, which is newest-parked first. Parking
 * a thread that is already parked brings it to the front; opening one from its
 * bubble does not reorder the stack.
 */
export const BUBBLE_PARKED_MAX = 6;
/** Figma "Bubble / Behind" by depth (inset in the 58 box, corner, opacity); deeper cards keep the last. */
export const BUBBLE_BEHIND_DEPTHS = [
  { inset: 3, radius: 18, opacity: 0.78 },
  { inset: 6, radius: 16, opacity: 0.5 },
  { inset: 9, radius: 14, opacity: 0.32 },
] as const;
/** The share of its gap a trailing card closes each 60 Hz frame. */
export const BUBBLE_TRAIL_FOLLOW = 0.35;
/** The bubble moved less than this since the last frame: it is at rest, and the trail may stop. */
export const BUBBLE_HEAD_STILL = 0.05;
/** Cards behind fade out and back as a drag starts and ends. */
export const BUBBLE_FOLD_MS = 180;
/** "Working": a 29 x 20 plate, radius 10, on the bottom-left corner; three 3 dots, 2 apart, stepping. */
export const BUBBLE_WORKING_LEFT = -4;
export const BUBBLE_WORKING_TOP = 42;
export const BUBBLE_WORKING_RADIUS = 10;
export const BUBBLE_WORKING_PADDING_X = 8;
export const BUBBLE_WORKING_PADDING_Y = 8.5;
export const BUBBLE_WORKING_DOT = 3;
export const BUBBLE_WORKING_DOT_GAP = 2;
export const BUBBLE_WORKING_STEP_MS = 300;
/** The plate's shadow: 0 / 2 blur 6 at 4% and 0 / 1 blur 2 at 6%, #12141C. */
export const BUBBLE_WORKING_SHADOW =
  '0px 2px 6px 0px rgba(18, 20, 28, 0.04), 0px 1px 2px 0px rgba(18, 20, 28, 0.06)';
/** A dimmed dot's opacity between its steps. */
export const BUBBLE_WORKING_DIM = 0.35;
/** "Answered": a 14 dot with a 1.5 ring in the background colour, top right. */
export const BUBBLE_READY_SIZE = 14;
export const BUBBLE_READY_RING = 1.5;
export const BUBBLE_READY_LEFT = 46;
export const BUBBLE_READY_TOP = -2;
/** The "+N" tile in the last face slot. */
export const BUBBLE_MORE_RADIUS = 7;
/**
 * The list (Figma "Bubble / List row"): 320 x 56 pills, radius 28, padding 11
 * / 10, 12 between a 34 face tile, the words and a 26 remove box with a 16
 * cross; 8 apart, starting 8 past the bubble, with "Clear all" (40, padding 16) last.
 */
export const BUBBLE_LIST_ROW_WIDTH = 320;
export const BUBBLE_LIST_ROW_HEIGHT = 56;
export const BUBBLE_LIST_ROW_PADDING_LEFT = 11;
export const BUBBLE_LIST_ROW_PADDING_RIGHT = 10;
export const BUBBLE_LIST_ROW_GAP = 12;
export const BUBBLE_LIST_TILE_SIZE = 34;
export const BUBBLE_LIST_REMOVE_SIZE = 26;
export const BUBBLE_LIST_ICON_SIZE = ICON_SIZE.sm;
export const BUBBLE_LIST_GAP = 8;
export const BUBBLE_CLEAR_ALL_HEIGHT = 40;
export const BUBBLE_CLEAR_ALL_PADDING_X = 16;
/**
 * Room the scrolling rows keep at their sides for the float shadow (blur 18),
 * which the scroll view would otherwise clip.
 */
export const BUBBLE_LIST_SHADOW_ROOM = 24;
export const BUBBLE_LIST_ENTER_MS = 180;
export const BUBBLE_LIST_EXIT_MS = 120;
export const BUBBLE_LIST_ENTER_SCALE = 0.96;
/** A newly parked bubble pops in from this scale where it lands. */
export const BUBBLE_POP_SCALE = 0.6;
/** The edge tab (Figma "Bubble / Edge tab"): 22 x 64 glass, outer corners 12, a 16 chevron. */
export const BUBBLE_TAB_WIDTH = 22;
export const BUBBLE_TAB_HEIGHT = 64;
export const BUBBLE_TAB_RADIUS = RADIUS.xl;
export const BUBBLE_TAB_ICON_SIZE = ICON_SIZE.sm;
export const BUBBLE_TAB_GLASS_OPACITY = 0.36;
/** Pulled this far off its edge, the tab lets the bubble back out. */
export const BUBBLE_TAB_PULL_DISTANCE = 24;
/**
 * The close target (Figma "Bubble / Close target"): 40 tall glass, padding 18,
 * 6 between a 16 cross and "Close", 34 above the bottom; red and a little
 * bigger with the bubble over it, which counts within 24 of its edge.
 */
export const BUBBLE_CLOSE_HEIGHT = 40;
export const BUBBLE_CLOSE_PADDING_X = 18;
export const BUBBLE_CLOSE_GAP = 6;
export const BUBBLE_CLOSE_ICON_SIZE = ICON_SIZE.sm;
export const BUBBLE_CLOSE_BOTTOM = 34;
export const BUBBLE_CLOSE_SLOP = 24;
/**
 * Above the target the zone reaches further: a bubble let go just over the tab
 * bar or the composer means Close, not a snap back to the side.
 */
export const BUBBLE_CLOSE_REACH_ABOVE = 72;
export const BUBBLE_CLOSE_OVER_SCALE = 1.1;
export const BUBBLE_CLOSE_GLASS_OPACITY = 0.5;
export const BUBBLE_CLOSE_OVER_OPACITY = 0.78;
/** How strongly the page blurs under the tab and the close target. */
export const BUBBLE_GLASS_BLUR = 20;
/**
 * The answer toast (Figma "Bubble / Answer toast"): 48 tall, radius 24,
 * padding 8, gap 10, 10 from each side under the status bar; 28 faces cut 9
 * into each other, a 36 open plate with a 16 chevron. It lifts after 6 s.
 */
export const BUBBLE_TOAST_HEIGHT = 48;
export const BUBBLE_TOAST_PADDING_X = 8;
export const BUBBLE_TOAST_GAP = 10;
export const BUBBLE_TOAST_INSET_X = 10;
export const BUBBLE_TOAST_TOP_GAP = 4;
export const BUBBLE_TOAST_FACE_SIZE = 28;
export const BUBBLE_TOAST_FACE_OVERLAP = 9;
export const BUBBLE_TOAST_OPEN_SIZE = 36;
export const BUBBLE_TOAST_ICON_SIZE = ICON_SIZE.sm;
export const BUBBLE_TOAST_LINGER_MS = 6000;
export const BUBBLE_TOAST_ENTER_MS = 220;
export const BUBBLE_TOAST_EXIT_MS = 160;
export const BUBBLE_TOAST_ENTER_OFFSET = -16;
/** The glow behind the toast, agents only: three blurred ellipses at 35% (Figma "Glow · agents only"). */
export const BUBBLE_TOAST_GLOW_COLORS = [purple[700], blue[550], orange[700]] as const;
export const BUBBLE_TOAST_GLOW_OPACITY = 0.35;
/** The glow spreads this far past the toast's sides and below it. */
export const BUBBLE_TOAST_GLOW_SPREAD = 14;
/** Where each glow ellipse sits across the toast, and its radius, as shares of its width (Figma). */
export const BUBBLE_TOAST_GLOW_CENTRES = [0.23, 0.52, 0.78] as const;
export const BUBBLE_TOAST_GLOW_RADIUS_SHARE = 0.2;
