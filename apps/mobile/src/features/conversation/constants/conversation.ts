/**
 * Conversation chrome: header, find in channel, thread strip and header, dividers, jump arrow,
 * notices, offline banner.
 */

import { DURATION, ICON_SIZE, RADIUS, TEXT_STEPS, white } from '@/src/design-system/tokens';

/**
 * Conversation and thread headers, on Settings' glass header (`GlassHeader`, a
 * 56 bar under the status bar): a 46 glass back button, then 6 apart a capsule
 * of glass as tall holding the title, and 6 apart a capsule of Call and "⋮".
 * Finding, the title's capsule becomes the field and widens into the actions'
 * place.
 */
export const CONVERSATION_HEADER_GAP = 6;
/** Each action's slot: 48 wide items, drawn 5 into each other on either side. */
export const CONVERSATION_HEADER_ACTION_WIDTH = 38;
/** Inside the find field's capsule, before its icon. */
export const CONVERSATION_HEADER_CAPSULE_PADDING_X = 14;
/**
 * Inside the title's capsule (`ChatAvatarContainer` in glass mode): a face
 * sits 4 in, 9 before the words, and the words end 17 short of the far end;
 * with an icon or nothing, the words sit 16 in and end 18 short.
 */
export const CONVERSATION_HEADER_TITLE_INSET = {
  avatar: { start: 4, gap: 9, end: 17 },
  plain: { start: 16, gap: 8, end: 18 },
} as const;
/** The title's face, 3 inside the capsule's height. */
export const CONVERSATION_HEADER_AVATAR_SIZE = 40;
/**
 * The `glass` colour laid again over the header's glass, on top of the glass's
 * own tint (85%), so the header reads nearly solid (about 94%), as the card is.
 */
export const CONVERSATION_HEADER_GLASS_FILL = 0.6;
/**
 * The header glass's rim: a 0.55 stroke along
 * the top and bottom, white in light, and in dark white at 12.5% on top and 8%
 * below. Its shadow is the theme's `glass` shadow.
 */
export const CONVERSATION_HEADER_RIM = {
  width: 0.55,
  light: { top: white[100], bottom: white[100] },
  dark: { top: white[12], bottom: white[8] },
} as const;
/**
 * The chat's top fade: its zone ends 1 past the
 * bar, and it builds over 48 up from there.
 */
export const CONVERSATION_HEADER_FADE_PAST_BAR = 1;
export const CONVERSATION_HEADER_FADE_HEIGHT = 48;
/** The title widening into the find field, the actions fading. */
export const CONVERSATION_HEADER_MORPH_MS = DURATION.normal;
/** The Call and "⋮" glyphs. */
export const CONVERSATION_HEADER_GLYPH_SIZE = ICON_SIZE.lg;
/** The back chevron. */
export const CONVERSATION_HEADER_BACK_SIZE = ICON_SIZE.xl;
/** The ticket page's bar still uses the conversation's old 36 buttons with 20 glyphs. */
export const CONVERSATION_HEADER_BUTTON_SIZE = 36;
export const CONVERSATION_HEADER_BUTTON_ICON_SIZE = ICON_SIZE.md;

/**
 * Find in this channel: the header's title capsule turns into the field (an
 * 18 search icon, 8 before the words) and back closes it.
 */
/** Android's wait before focusing the find field; global search measured 300 as the first reliable delay. */
export const FIND_ANDROID_FOCUS_DELAY_MS = 300;
export const FIND_HEADER_ICON_SIZE = ICON_SIZE.md;
/** The tool trays' search pill (`SearchPill`): 36 tall, 12 at the sides, a 16 icon 8 before the words. */
export const FIND_FIELD_HEIGHT = 36;
export const FIND_FIELD_PADDING_X = 12;
export const FIND_FIELD_GAP = 8;
export const FIND_FIELD_ICON_SIZE = ICON_SIZE.sm;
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
/** The find field's words, the `body` step. */
export const FIND_FIELD_FONT_SIZE = TEXT_STEPS.body.size;
export const FIND_FIELD_LETTER_SPACING = TEXT_STEPS.body.letterSpacing;
/** The next page loads once the results are scrolled within this share of their end. */
export const FIND_LOAD_MORE_THRESHOLD = 0.4;

/**
 * Thread strip. Fixed height (20 faces, 12 padding, 1 border each side), so the
 * hook that joins it to the avatar can end at the strip's vertical centre
 * without measuring anything.
 */
export const THREAD_STRIP_HEIGHT = 46;
export const THREAD_STRIP_RADIUS = RADIUS.xl;
export const THREAD_STRIP_PADDING = 12;
export const THREAD_STRIP_GAP = 10;
export const THREAD_STRIP_AVATAR_SIZE = 20;
export const THREAD_STRIP_AVATAR_OVERLAP = 6;
export const THREAD_STRIP_MAX_AVATARS = 3;
export const THREAD_STRIP_CHEVRON_SIZE = ICON_SIZE.sm;
export const THREAD_HOOK_RADIUS = RADIUS.lg;
/** Gap between the avatar and where the hook starts. */
export const THREAD_HOOK_TOP_GAP = 6;

/** The "You're all caught up" caption sits this far above the typing bar. */
export const CAUGHT_UP_GAP = 8;

/**
 * Jump arrow (Figma "Room / Jump arrow"): a 40 raised circle with a 20
 * chevron, centred across the conversation and 12 above the typing bar. It fades in
 * from 90%.
 */
export const JUMP_ARROW_SIZE = 40;
export const JUMP_ARROW_ICON_SIZE = ICON_SIZE.md;
export const JUMP_ARROW_GAP = 12;
export const JUMP_ARROW_ENTER_MS = DURATION.fast;
export const JUMP_ARROW_EXIT_MS = DURATION.fast;
export const JUMP_ARROW_ENTER_SCALE = 0.9;

/**
 * Dividers (date, "New", Figma "Room / Divider"): a `body-sm` line with 21
 * above and below, a 62 row. With the 12 each message keeps above and below
 * itself, the words sit 33 from the message on either side. Figma's 32 / 12
 * left them crowding the message under them. The row stays Figma's 62, so the
 * list's height estimates don't move.
 */
const DIVIDER_LINE_HEIGHT = TEXT_STEPS['body-sm'].lineHeight;
export const DIVIDER_PADDING_TOP = 21;
export const DIVIDER_PADDING_BOTTOM = 21;
export const DIVIDER_HEIGHT = DIVIDER_PADDING_TOP + DIVIDER_LINE_HEIGHT + DIVIDER_PADDING_BOTTOM;
/** The date's hairlines, as in Discord: 12 clear of the words, ending at the messages' 16 edge. */
export const DATE_RULE_GAP = 12;
export const DATE_RULE_THICKNESS = 1;
/** Space above and below the thread's "N replies" rule, drawn with the date's hairlines. */
export const REPLIES_RULE_PADDING_Y = 6;
/** The "NEW" tag that ends the unread line: accent fill, 4 corners, 6 / 1 padding. */
export const NEW_TAG_RADIUS = 4;
export const NEW_TAG_PADDING_X = 6;
export const NEW_TAG_PADDING_Y = 1;
/**
 * The date that floats over the list while it scrolls: the
 * divider's words on a raised chip, outlined and shadowed like the thread
 * strip so it reads as above the messages, not cut into them. 12 / 6 padding,
 * 8 from the top of the list.
 */
export const FLOATING_DATE_PADDING_X = 12;
export const FLOATING_DATE_PADDING_Y = 6;
export const FLOATING_DATE_INSET_TOP = 8;

/** Thread screen header: the mark ("#", lock, person, people) before the conversation's name. */
export const THREAD_HEADER_PLACE_ICON_SIZE = 13;
/** Between a header subtitle's lead (that mark) and its words. */
export const CONVERSATION_HEADER_SUBTITLE_GAP = 4;
/** Keeps the header above the thread list that scrolls under it. */
export const THREAD_HEADER_Z_INDEX = 40;

/** The conversation goes to its end once more after a screen over it (a thread) has popped off. */
export const CONVERSATION_RETURN_SETTLE_MS = 380;

/**
 * A thread of at most this many rows (parent, divider, replies, date rows)
 * opens at its parent and reads down from the top; a longer one opens at its
 * latest reply.
 */
export const THREAD_START_AT_TOP_MAX_ROWS = 8;

/** The horizontal inset the thread list puts around every row. */
export const THREAD_LIST_INSET = 12;
/**
 * How far past each edge the conversation and thread lists keep rows drawn. Every
 * point past the screen is rows mounted and laid out before they are seen
 * (the classic lists keep 50 and 250); too little shows blank space on a
 * hard fling. About half a screen covers a fling now that a flat row costs
 * no more than a classic one, at less than half the mount cost of a screen.
 */
export const CONVERSATION_LIST_DRAW_DISTANCE = 400;

/**
 * Conversation states Figma does not draw (nothing yet, loading, failed), set in the
 * conversation's type: a Title line, Body/Small 4 under it, and a 36 surface pill 16
 * below for a retry, centred in the list's own overlay. Skeleton rows are
 * message rows (32 face, 12 to the body) of 12 bars, each centred on a 22
 * body line, pulsing to 55% unless motion is reduced.
 */
export const CONVERSATION_NOTICE_GAP = 4;
export const CONVERSATION_NOTICE_ACTION_GAP = 16;
export const CONVERSATION_NOTICE_ACTION_HEIGHT = 36;
export const CONVERSATION_NOTICE_ACTION_PADDING_X = 16;
export const CONVERSATION_SKELETON_BAR_HEIGHT = 12;
export const CONVERSATION_SKELETON_NAME_WIDTH = 96;
export const CONVERSATION_SKELETON_PULSE_MS = 800;
export const CONVERSATION_SKELETON_PULSE_OPACITY = 0.55;

/**
 * Offline banner over the typing bar: the bar's 16 sides, radius 12, 12 / 8
 * padding, 8 between a 16 icon and the Body/Small words, 8 under it.
 */
export const OFFLINE_BANNER_INSET_X = 16;
export const OFFLINE_BANNER_RADIUS = RADIUS.xl;
export const OFFLINE_BANNER_PADDING_X = 12;
export const OFFLINE_BANNER_PADDING_Y = 8;
export const OFFLINE_BANNER_GAP = 8;
export const OFFLINE_BANNER_ICON_SIZE = ICON_SIZE.sm;
export const OFFLINE_BANNER_MARGIN_BOTTOM = 8;
/** Reconnect is a text button, so its touch area reaches this far past its words. */
export const OFFLINE_BANNER_HIT_SLOP = 8;
