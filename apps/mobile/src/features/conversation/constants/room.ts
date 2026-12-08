/** Room chrome: header, find in channel, thread strip and header, dividers, jump arrow, notices, offline banner. */

import { FILE_CARD_SHADOW } from './message-rows';
import { MIN_TOUCH_TARGET } from './interaction';

/**
 * Room header below the safe area: a 36 button with 14 above and 15 below, 65
 * tall. The "Room / Header" component reads 44 (4 / 4), but every room screen
 * in Figma (channel, DM, threads, find, info) places it at 14 / 15 under the
 * status bar, and the screens are what ships.
 */
export const ROOM_HEADER_PADDING_TOP = 14;
export const ROOM_HEADER_PADDING_BOTTOM = 15;
export const ROOM_HEADER_BUTTON_SIZE = 36;
/** Up and down to 44 for the header's 36 tall buttons that are wider already (title, call). */
export const ROOM_HEADER_HIT_SLOP = {
  top: (MIN_TOUCH_TARGET - ROOM_HEADER_BUTTON_SIZE) / 2,
  bottom: (MIN_TOUCH_TARGET - ROOM_HEADER_BUTTON_SIZE) / 2,
} as const;
export const ROOM_HEADER_BUTTON_ICON_SIZE = 20;
export const ROOM_HEADER_PADDING_LEFT = 10;
export const ROOM_HEADER_PADDING_RIGHT = 12;
export const ROOM_HEADER_CHEVRON_SIZE = 12;
export const ROOM_HEADER_AVATAR_SIZE = 32;
/** A channel's title sits 14 from the back button; a DM leads with its avatar at 4, then the name at 2 past the 8 gap. */
export const ROOM_HEADER_CHANNEL_TITLE_PADDING_LEFT = 14;
export const ROOM_HEADER_DM_AVATAR_PADDING_LEFT = 4;
export const ROOM_HEADER_DM_TITLE_PADDING_LEFT = 2;
/** Between the title's avatar, lock icon and words. */
export const ROOM_HEADER_TITLE_GAP = 8;
/** Between a channel's name and the chevron after it. */
export const ROOM_HEADER_TITLE_CHEVRON_GAP = 3;
/** Between the title line and the subtitle under it. */
export const ROOM_HEADER_SUBTITLE_GAP = 1;
/** The call button's chevron tucks this far into the button's right edge. */
export const ROOM_HEADER_CALL_CHEVRON_MARGIN_LEFT = -7;

/**
 * Find in this channel (Figma "Room / Header", Kind=Search): the title and
 * actions give way to a 36 field (radius 18, 12 at the sides, 8 between a 16
 * search icon and the words) and a Cancel with 8 either side, the header
 * ending 8 in so "Cancel" sits 16 from the edge.
 */
/** Android's wait before focusing the find field; global search measured 300 as the first reliable delay. */
export const FIND_ANDROID_FOCUS_DELAY_MS = 300;
export const FIND_HEADER_PADDING_RIGHT = 8;
export const FIND_FIELD_HEIGHT = 36;
export const FIND_FIELD_PADDING_X = 12;
export const FIND_FIELD_GAP = 8;
export const FIND_FIELD_ICON_SIZE = 16;
export const FIND_CANCEL_PADDING_X = 8;
/** The "4 messages" row over the results: 16 at the sides, 12 above and below. */
export const FIND_COUNT_PADDING_X = 16;
export const FIND_COUNT_PADDING_Y = 12;
/** A one-line result: 12 + a 20 header, 2, a 22 line + 12. */
export const FIND_RESULT_ESTIMATED_HEIGHT = 68;
/** The error note sits this far below the top of the results, 32 in from the sides. */
export const FIND_NOTE_PADDING_TOP = 48;
export const FIND_NOTE_PADDING_X = 32;
/** "No message in #channel says …" (Figma "Find / Nothing found"): 160 down, 24 in from the sides. */
export const FIND_EMPTY_PADDING_TOP = 160;
export const FIND_EMPTY_PADDING_X = 24;
/** The find field's words, Figma Type/Body (16 on the body's 22 line). */
export const FIND_FIELD_FONT_SIZE = 16;
export const FIND_FIELD_LETTER_SPACING = -0.176;
/** The next page loads once the results are scrolled within this share of their end. */
export const FIND_LOAD_MORE_THRESHOLD = 0.4;

/**
 * Thread strip. Fixed height (20 faces, 12 padding, 1 border each side), so the
 * hook that joins it to the avatar can end at the strip's vertical centre
 * without measuring anything.
 */
export const THREAD_STRIP_HEIGHT = 46;
export const THREAD_STRIP_RADIUS = 12;
export const THREAD_STRIP_PADDING = 12;
export const THREAD_STRIP_GAP = 10;
export const THREAD_STRIP_AVATAR_SIZE = 20;
export const THREAD_STRIP_AVATAR_OVERLAP = 6;
export const THREAD_STRIP_MAX_AVATARS = 3;
export const THREAD_STRIP_CHEVRON_SIZE = 16;
export const THREAD_HOOK_RADIUS = 10;
/** Gap between the avatar and where the hook starts. */
export const THREAD_HOOK_TOP_GAP = 6;

/** The "You're all caught up" caption sits this far above the typing bar. */
export const CAUGHT_UP_GAP = 8;

/**
 * Jump arrow (Figma "Room / Jump arrow"): a 40 raised circle with a 20
 * chevron, centred across the room and 12 above the typing bar. It fades in
 * from 90% and goes quicker than it came.
 */
export const JUMP_ARROW_SIZE = 40;
export const JUMP_ARROW_ICON_SIZE = 20;
export const JUMP_ARROW_GAP = 12;
/** Figma: 0 / 2 blur 3 at 4% and 0 / 1 blur 1 at 6%, #12141C. */
export const JUMP_ARROW_SHADOW = FILE_CARD_SHADOW;
export const JUMP_ARROW_ENTER_MS = 160;
export const JUMP_ARROW_EXIT_MS = 120;
export const JUMP_ARROW_ENTER_SCALE = 0.9;

/**
 * Dividers (date, "New", Figma "Room / Divider"): an 18 text line with 22
 * above and below, a 62 row. With the 12 each message keeps above and below
 * itself, the words sit 34 from the message on either side. Figma's 32 / 12
 * left them crowding the message under them. The row stays Figma's 62, so the
 * list's height estimates don't move.
 */
const DIVIDER_LINE_HEIGHT = 18;
export const DIVIDER_PADDING_TOP = 22;
export const DIVIDER_PADDING_BOTTOM = 22;
export const DIVIDER_HEIGHT = DIVIDER_PADDING_TOP + DIVIDER_LINE_HEIGHT + DIVIDER_PADDING_BOTTOM;
/**
 * The date that floats over the list while it scrolls: the
 * divider's words on a raised chip, outlined and shadowed like the thread
 * strip so it reads as above the messages, not cut into them. 12 / 6 padding,
 * 8 from the top of the list.
 */
export const FLOATING_DATE_PADDING_X = 12;
export const FLOATING_DATE_PADDING_Y = 6;
export const FLOATING_DATE_INSET_TOP = 8;

/**
 * Thread screen header: the room header's bar (back on the left, park on the
 * right), with the repliers' faces (20, each starting 14 past the last) and
 * the reply count between them. Its height below the status bar.
 */
export const THREAD_HEADER_HEIGHT =
  ROOM_HEADER_PADDING_TOP + ROOM_HEADER_BUTTON_SIZE + ROOM_HEADER_PADDING_BOTTOM;
export const THREAD_HEADER_AVATAR_SIZE = 20;
export const THREAD_HEADER_AVATAR_OVERLAP = 6;
export const THREAD_HEADER_MAX_AVATARS = 3;
/** Between the faces and the title. */
export const THREAD_HEADER_GAP = 8;
/** Keeps the header above the thread list that scrolls under it. */
export const THREAD_HEADER_Z_INDEX = 40;

/** The room goes to its end once more after a screen over it (a thread) has popped off. */
export const ROOM_RETURN_SETTLE_MS = 380;

/**
 * A thread of at most this many rows (parent, divider, replies, date rows)
 * opens at its parent and reads down from the top; a longer one opens at its
 * latest reply.
 */
export const THREAD_START_AT_TOP_MAX_ROWS = 8;

/** The horizontal inset the thread list puts around every row. */
export const THREAD_LIST_INSET = 12;
/**
 * How far past each edge the room and thread lists keep rows drawn. Every
 * point past the screen is rows mounted and laid out before they are seen
 * (the classic lists keep 50 and 250); too little shows blank space on a
 * hard fling. About half a screen covers a fling now that a flat row costs
 * no more than a classic one, at less than half the mount cost of a screen.
 */
export const CONVERSATION_LIST_DRAW_DISTANCE = 400;

/**
 * Room states Figma does not draw (nothing yet, loading, failed), set in the
 * room's type: a Title line, Body/Small 4 under it, and a 36 surface pill 16
 * below for a retry, centred in the list's own overlay. Skeleton rows are
 * message rows (32 face, 12 to the body) of 12 bars, each centred on a 22
 * body line, pulsing to 55% unless motion is reduced.
 */
export const ROOM_NOTICE_GAP = 4;
export const ROOM_NOTICE_ACTION_GAP = 16;
export const ROOM_NOTICE_ACTION_HEIGHT = 36;
export const ROOM_NOTICE_ACTION_PADDING_X = 16;
export const ROOM_SKELETON_BAR_HEIGHT = 12;
export const ROOM_SKELETON_NAME_WIDTH = 96;
export const ROOM_SKELETON_PULSE_MS = 800;
export const ROOM_SKELETON_PULSE_OPACITY = 0.55;

/**
 * Offline banner over the typing bar: the bar's 16 sides, radius 12, 12 / 8
 * padding, 8 between a 16 icon and the Body/Small words, 8 under it.
 */
export const OFFLINE_BANNER_INSET_X = 16;
export const OFFLINE_BANNER_RADIUS = 12;
export const OFFLINE_BANNER_PADDING_X = 12;
export const OFFLINE_BANNER_PADDING_Y = 8;
export const OFFLINE_BANNER_GAP = 8;
export const OFFLINE_BANNER_ICON_SIZE = 16;
export const OFFLINE_BANNER_MARGIN_BOTTOM = 8;
/** Reconnect is a text button, so its touch area reaches this far past its words. */
export const OFFLINE_BANNER_HIT_SLOP = 8;
