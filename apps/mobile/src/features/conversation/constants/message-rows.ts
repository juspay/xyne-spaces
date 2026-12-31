/** Message rows and the widgets inside them: cards, photos, code, calls, system events, plans, swipe. */
import type { PressableStateCallbackType } from 'react-native';

import {
  DURATION,
  FONTS,
  ICON_SIZE,
  RADIUS,
  TEXT_STEPS,
  TEXT_STYLE,
} from '@/src/design-system/tokens';

import { PRESSED_OPACITY } from './interaction';

/** Message row: px 16, py 12, 12 between the avatar and the body. */
export const MESSAGE_PADDING_X = 16;
export const MESSAGE_PADDING_Y = 12;
export const MESSAGE_GAP = 12;
export const MESSAGE_AVATAR_SIZE = 32;
/** How far past its edges a message face (and a code block's Show more) takes a tap. */
export const FACE_HIT_SLOP = 6;
export const MESSAGE_HEADER_GAP = 6;
/** The message body is the `body` step: 16 on 22. */
export const MESSAGE_BODY_LINE_HEIGHT = TEXT_STEPS.body.lineHeight;
/** The chat's 7.3 average glyph width is for 15px text; this is it scaled to the 16px body. */
export const MESSAGE_BODY_CHAR_WIDTH = 7.8;
/** The header time's average glyph width, `body-xs` (12px) Inter, a little over. */
export const MESSAGE_META_CHAR_WIDTH = 6.4;
/** What each tag after a header's name takes, its gap included: AGENT, and a mark. */
export const MESSAGE_AGENT_TAG_SPAN = 56;
export const MESSAGE_HEADER_MARK_SPAN = 20;
export const MESSAGE_EDITED_MARK_SPAN = 54;
/** Space between the words and each extra under them (reactions, files, thread). */
export const MESSAGE_EXTRAS_GAP = 8;
/** What the body gives up to the sides: both paddings, the avatar and the gap beside it. */
export const MESSAGE_BODY_HORIZONTAL_CHROME =
  MESSAGE_PADDING_X * 2 + MESSAGE_AVATAR_SIZE + MESSAGE_GAP;
/**
 * The shared markdown renderer subtracts its bubble padding from the width it
 * is given; this is that number, so the flat body can hand it a width that
 * nets out to the real one.
 */
export const RENDERER_BUBBLE_PADDING = 16;

/** The bottom margin the shared content block puts under the words. */
export const CONTENT_INNER_MARGIN = 10;
/**
 * The empty line the shared renderer adds after a closing list or code block
 * (see `bodyEndsWithGuardLine`): one body line, which the flat row takes back.
 */
export const BODY_GUARD_LINE_HEIGHT = MESSAGE_BODY_LINE_HEIGHT;

/**
 * A second message from the same sender, close in time, joins the block above
 * it: no avatar, no header, and its words sit this far under the last element
 * of the message before, well under the gap between two people, so a run reads
 * as one block. The conversation and the thread share it.
 */
export const CONTINUATION_GAP = 6;
/**
 * The row above keeps its bottom padding, so a continuation pulls up by the
 * difference instead of adding its own top padding (negative: it overlaps that
 * padding, which is empty).
 */
export const CONTINUATION_TOP_OFFSET = CONTINUATION_GAP - MESSAGE_PADDING_Y;

/**
 * Long messages fold to 11 lines, the last two fading into the row, with a
 * coral "Read more" (the `body` step, semibold) under them.
 */
export const COLLAPSED_LINES = 11;
export const COLLAPSE_FADE_HEIGHT = MESSAGE_BODY_LINE_HEIGHT * 2;
const READ_MORE_LINE_HEIGHT = TEXT_STEPS.body.lineHeight;
/** The shared "Read more" link keeps its own 4 above and below. */
export const READ_MORE_BLOCK_HEIGHT = READ_MORE_LINE_HEIGHT + 4 * 2;
/** The link's type; its colour is the palette's `readMore`. */
export const READ_MORE_TEXT_STYLE = {
  ...TEXT_STYLE.body,
  fontFamily: FONTS.semibold,
} as const;

/** Agent tag beside the name: 4 / 2 padding, radius 4, a tiny label. */
export const AGENT_TAG_RADIUS = RADIUS.sm;
export const AGENT_TAG_PADDING_X = 4;
export const AGENT_TAG_PADDING_Y = 2;

/** File card: 60 tall, a bare 20 icon, 12 padding and gaps. */
export const FILE_CARD_RADIUS = RADIUS.xl;
export const FILE_CARD_PADDING = 12;
export const FILE_CARD_MIN_HEIGHT = 60;
export const FILE_CARD_ICON_SIZE = ICON_SIZE.md;
export const FILE_CARD_CHEVRON_SIZE = ICON_SIZE.sm;
/** Between the file's name and the line under it: none, so a `body-sm` name over a `body-xs` line fills the 60. */
export const FILE_CARD_TEXT_GAP = 0;

/**
 * Photos in a message (Figma "Photos in a message", 14 Oct): a flat grid at
 * most 300 wide, radius 16 outside, 3 between photos, each photo edged in 1 of
 * 5% black. A lone photo keeps its shape between 4:5 and 2:1.
 */
export const PHOTO_GRID_MAX_WIDTH = 300;
export const PHOTO_GRID_GAP = 3;
export const PHOTO_GRID_RADIUS = RADIUS['2xl'];
export const PHOTO_GRID_MAX_CELLS = 4;
export const PHOTO_MIN_ASPECT = 4 / 5;
export const PHOTO_MAX_ASPECT = 2;
/** A lone photo whose size the message doesn't carry: the chat's default 4:3. */
export const PHOTO_UNKNOWN_ASPECT = 4 / 3;
/** The hairline around each photo: the foreground at 5%, so it holds in light and dark. */
export const PHOTO_CELL_EDGE_OPACITY = 0.05;
/** A video's play button: a 44 circle of 20% black with a 20 white triangle. */
export const PHOTO_PLAY_SIZE = 44;
export const PHOTO_PLAY_ICON_SIZE = ICON_SIZE.md;
/** A video's length: 12 medium white on 20% black, radius 6, 6 / 2 padding, 8 in from the bottom left. */
export const PHOTO_LENGTH_INSET = 8;
export const PHOTO_LENGTH_RADIUS = RADIUS.md;
export const PHOTO_LENGTH_PADDING_X = 6;
export const PHOTO_LENGTH_PADDING_Y = 2;
/** A placeholder's icon while the photo has no picture yet. */
export const PHOTO_PLACEHOLDER_ICON_SIZE = ICON_SIZE.lg;

/**
 * Cards in a message (Figma "Tickets & code", 14 Oct; Widgets): a grey
 * frame, radius 16, holding a white card 4 inside it (`MessageCardFrame`).
 */
export const MESSAGE_CARD_FRAME_PADDING = 4;

/**
 * Ticket card (Figma Widgets "Ticket · number first"): radius 16 outside, the
 * white stub radius 12 with 14 / 11 padding and 6 between its two 20 lines,
 * notched with a 6 radius at the middle of each side. Top line: the status
 * mark 8 from the mono number, and on the right the priority bars 10 from
 * a 20 face. Under it the title, one `h4` line, cut with an ellipsis.
 */
export const TICKET_CARD_RADIUS = RADIUS['2xl'];
export const TICKET_STUB_RADIUS = RADIUS.xl;
export const TICKET_STUB_PADDING_X = 14;
export const TICKET_STUB_PADDING_Y = 11;
export const TICKET_STUB_GAP = 6;
export const TICKET_NOTCH_RADIUS = 6;
export const TICKET_NUMBER_ROW_HEIGHT = 20;
export const TICKET_NUMBER_GAP = 8;
/** Between the priority bars and the face on the right of the top line. */
export const TICKET_TRAILING_GAP = 10;
export const TICKET_ASSIGNEE_SIZE = 20;
/** The face's corner at 20 (Figma Avatar: 34% to whole pixels). */
export const TICKET_ASSIGNEE_RADIUS = 7;
/** Figma "Avatar / Unassigned": a dashed 1 outline round a 12 user icon. */
export const TICKET_UNASSIGNED_ICON_SIZE = ICON_SIZE.xs;
export const TICKET_TITLE_LINE_HEIGHT = TEXT_STEPS.h4.lineHeight;
/** The status and priority icons on a ticket's top line. */
export const TICKET_MARK_SIZE = ICON_SIZE.sm;

/** Pull request card: radius 16 outside, a 12 white card with 12 padding, the title (`h4`, up to two lines) 4 above a `body-xs` line. */
export const PULL_REQUEST_CARD_RADIUS = RADIUS['2xl'];
export const PULL_REQUEST_INNER_RADIUS = RADIUS.xl;
export const PULL_REQUEST_INNER_PADDING = 12;
export const PULL_REQUEST_INNER_GAP = 4;
export const PULL_REQUEST_TITLE_LINE_HEIGHT = TEXT_STEPS.h4.lineHeight;
export const PULL_REQUEST_TITLE_MAX_LINES = 2;
export const PULL_REQUEST_META_LINE_HEIGHT = TEXT_STEPS['body-xs'].lineHeight;
/** A code block in the words (Figma "Code / Block", its code part): radius 12, a hairline, the `code` step. */
export const CODE_BLOCK_RADIUS = RADIUS.xl;
export const CODE_BLOCK_PADDING = 12;
export const CODE_BLOCK_FONT_SIZE = TEXT_STEPS.code.size;
export const CODE_BLOCK_LINE_HEIGHT = TEXT_STEPS.code.lineHeight;
/**
 * The flat row's code block (Figma Widgets "Code / Block"): the white code
 * panel sits 4 inside a grey frame of radius 16, in the `code` step.
 * Where the shared renderer still draws one (a Flow card's code, a block
 * inside a list or quote), the frame is its 4 wide border.
 */
export const CODE_FRAME_RADIUS = RADIUS['2xl'];
export const CODE_FRAME_FONT_SIZE = TEXT_STEPS.code.size;
/**
 * A fenced block in the words, drawn by the conversation (Figma "Long code: download,
 * upload, Show more over the cut"). 4 under the words, a grey
 * frame (radius 16, 4 at the sides and bottom) holds a 40 tall header and the
 * white panel. The header: 8 in, the name (`body-sm` medium) taking the room,
 * then Download and Copy as 36 round buttons with 16 icons. The panel: radius
 * 12, 10 above and below, 12 right, rows in the `code` step, each led by its
 * number (Text/Lowest) right-aligned in a 34 column with 14 after it.
 */
export const CODE_FRAME_GAP_ABOVE = 4;
/** Words after a block: the body's own paragraph spacing (Figma ends on the block). */
export const CODE_FRAME_GAP_BELOW = 8;
export const CODE_FRAME_PADDING = MESSAGE_CARD_FRAME_PADDING;
export const CODE_FRAME_STYLE = {
  borderRadius: CODE_FRAME_RADIUS,
  paddingHorizontal: CODE_FRAME_PADDING,
  paddingBottom: CODE_FRAME_PADDING,
} as const;
export const CODE_HEADER_HEIGHT = 40;
/** 8 between the header's buttons (Figma: none), so their 44 touch areas do not overlap. */
export const CODE_HEADER_STYLE = {
  height: CODE_HEADER_HEIGHT,
  paddingLeft: 8,
  columnGap: 8,
} as const;
export const CODE_HEADER_BUTTON_SIZE = 36;
export const CODE_HEADER_ICON_SIZE = ICON_SIZE.sm;
export const CODE_PANEL_RADIUS = RADIUS.xl;
export const CODE_PANEL_PADDING_Y = 10;
export const CODE_PANEL_PADDING_RIGHT = 12;
export const CODE_LINE_HEIGHT = TEXT_STEPS.code.lineHeight;
export const CODE_NUMBER_COLUMN_WIDTH = 34;
export const CODE_NUMBER_GAP = 14;
/**
 * The mono glyph's advance: 0.602 em, a hair wider than Geist Mono's 0.6, so
 * rows never overrun. Known gap: wide characters (CJK, emoji) take two
 * columns but count as one.
 */
export const CODE_CHAR_WIDTH = CODE_FRAME_FONT_SIZE * 0.602;
/** A wrapped line's later rows sit this many characters past the line's own indent. */
export const CODE_WRAP_INDENT = 2;
/** A tab's columns, so a row can count characters (Figma has no tabs). */
export const CODE_TAB_WIDTH = 2;
/**
 * Over 12 rows the panel folds to its top padding, 12 rows and a 6 sliver of
 * the 13th, and clips. A 56 fade covers its foot
 * (clear, then the panel's colour from 0.55), and "Show more" sits 14 under
 * the fade's top: 32 tall, radius 16, 11 left and 13 right, a 12 chevron 6
 * before `body-xs` medium words, white with the row shadow.
 */
export const CODE_FOLD_ROWS = 12;
export const CODE_FOLDED_PANEL_HEIGHT =
  CODE_PANEL_PADDING_Y + CODE_FOLD_ROWS * CODE_LINE_HEIGHT + 6;
export const CODE_FADE_LOCATIONS = [0, 0.55, 1] as const;
export const CODE_FOLD_STYLE = {
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  height: 56,
  alignItems: 'center',
  paddingTop: 14,
} as const;
export const CODE_SHOW_MORE_STYLE = {
  height: 32,
  borderRadius: 16,
  paddingLeft: 11,
  paddingRight: 13,
  columnGap: 6,
} as const;
export const CODE_SHOW_MORE_ICON_SIZE = ICON_SIZE.xs;
/**
 * A card right under the header (a ticket row has no words): Figma's body
 * puts 4 between the header and a card, 2 more than above words.
 */
export const CARD_UNDER_HEADER_OFFSET = 2;
/**
 * Call card (Figma Widgets "Calls"), drawn as a message from whoever started
 * the call: their 32 face and the name and time header, then the card 4 under
 * it (the header's 2, then `CARD_UNDER_HEADER_OFFSET`).
 *
 * Live and you're in: one grey row of radius 16, 12 / 10 / 10 padding, 10
 * gaps: a white 32 icon tile (radius 12, a 16 phone, a 10 green dot), a
 * `body-sm` title over a `body-xs` line, 20 faces 14 apart (radius 7), and, live, a
 * 32 tall green Join button with 16 at its sides.
 *
 * Ended and missed: a grey frame (radius 16, 4 at the sides and bottom) round
 * a 36 head (8 at the sides, 6 gaps: a 15 phone-cancel, "Call ended", the
 * title) over a white panel (radius 12, 12 padding, 12 gaps): the length
 * (`h4`) over a `body-xs` line beside 24 faces 17 apart (radius 8), then 40 tall
 * buttons 8 apart with 20 at their sides and a 1.5 outline.
 */
export const CALL_HEADER_HEIGHT = TEXT_STEPS.h4.lineHeight + 2 + CARD_UNDER_HEADER_OFFSET;
export const CALL_CARD_RADIUS = RADIUS['2xl'];
export const CALL_LIVE_PADDING_LEFT = 12;
export const CALL_LIVE_PADDING_RIGHT = 10;
export const CALL_LIVE_PADDING_Y = 10;
export const CALL_LIVE_GAP = 10;
export const CALL_ICON_TILE_SIZE = 32;
export const CALL_ICON_TILE_RADIUS = RADIUS.xl;
export const CALL_ICON_SIZE = ICON_SIZE.sm;
export const CALL_LIVE_DOT_SIZE = 10;
/** The dot hangs 3 over the tile's top right corner, cut clear of the tile by the avatar's gap. */
export const CALL_LIVE_DOT_OFFSET = -3;
export const CALL_TITLE_LINE_HEIGHT = TEXT_STEPS['body-sm'].lineHeight;
export const CALL_DETAIL_LINE_HEIGHT = TEXT_STEPS['body-xs'].lineHeight;
export const CALL_LIVE_FACE_SIZE = 20;
export const CALL_LIVE_FACE_OVERLAP = 6;
export const CALL_LIVE_FACE_RADIUS = 7;
/** Three faces at most; anyone past them is the "+N" tile. */
export const CALL_MAX_FACES = 3;
export const CALL_JOIN_HEIGHT = 32;
export const CALL_JOIN_PADDING_X = 16;
/** 6 above and below grows the 32 Join button's touch to 44. */
export const CALL_JOIN_HIT_SLOP = 6;
export const CALL_ENDED_HEAD_HEIGHT = 36;
export const CALL_ENDED_HEAD_PADDING_X = 8;
export const CALL_ENDED_HEAD_GAP = 6;
export const CALL_ENDED_ICON_SIZE = ICON_SIZE.sm;
export const CALL_ENDED_PANEL_RADIUS = RADIUS.xl;
export const CALL_ENDED_PANEL_PADDING = 12;
export const CALL_ENDED_PANEL_GAP = 12;
export const CALL_ENDED_SUMMARY_GAP = 12;
export const CALL_LENGTH_LINE_HEIGHT = TEXT_STEPS.h4.lineHeight;
export const CALL_ENDED_FACE_SIZE = 24;
export const CALL_ENDED_FACE_OVERLAP = 7;
export const CALL_ENDED_FACE_RADIUS = 8;
export const CALL_BUTTON_HEIGHT = 40;
export const CALL_BUTTON_PADDING_X = 20;
export const CALL_BUTTON_GAP = 8;
export const CALL_BUTTON_BORDER = 1.5;
/** 2 above and below grows a 40 button's touch to 44. */
export const CALL_BUTTON_HIT_SLOP = 2;
/**
 * A system event (Figma Widgets "System messages"): one centred `body-xs`
 * line, 8 above and below, 16 at the sides; names in Text/Low medium, the
 * rest and the time in Text/Lowest.
 */
export const SYSTEM_EVENT_PADDING_X = 16;
export const SYSTEM_EVENT_PADDING_Y = 8;
export const SYSTEM_EVENT_LINE_HEIGHT = TEXT_STEPS['body-xs'].lineHeight;
/** A grouped event line: the words, a 12 chevron in Text/Lowest, 2, then " · time". */
export const SYSTEM_GROUP_CHEVRON_SIZE = ICON_SIZE.xs;
export const SYSTEM_GROUP_GAP = 2;
/**
 * A link in the words as a smart link (Figma "Embeds"): the
 * line's words and chips wrap 6 apart, centred on each other, and the line
 * sits 6 from the words around it. The chip: 26 tall, radius 8, 6 in on the
 * left and 8 on the right, 6 gaps: a 16 icon (a ticket's 14 status), the
 * name (`body-sm` medium) in Text/Default, then what it is (`body-sm`) in
 * Text/Low, cut at about 118.
 */
export const SMART_LINK_GAP = 6;
export const SMART_LINK_HEIGHT = 26;
export const SMART_LINK_STYLE = {
  height: SMART_LINK_HEIGHT,
  borderRadius: RADIUS.lg,
  paddingLeft: 6,
  paddingRight: 8,
  columnGap: SMART_LINK_GAP,
} as const;
export const SMART_LINK_ICON_SIZE = ICON_SIZE.sm;
export const SMART_LINK_DETAIL_TEXT_STYLE = { maxWidth: 118 } as const;
/** A chip's widest for the row estimate (Figma's ticket), before its words load. */
export const SMART_LINK_ESTIMATED_WIDTH = 230;
/** The name's glyphs at 14 medium (Figma: "#5621" 42, "Checkout v2" 84). */
export const SMART_LINK_NAME_CHAR_WIDTH = 8;
/**
 * A line with more words than about one row of Figma's 317 body is a
 * paragraph: its links stay plain, so it folds line by line as words do.
 */
export const SMART_LINK_LINE_MAX_CHARS = Math.floor(317 / MESSAGE_BODY_CHAR_WIDTH);

/**
 * Swipe a message (Figma "Room / Swipe action"). The drag starts past 12
 * sideways and fails past 8 vertically, so the list's scroll always wins, and
 * never from the 20 nearest the left edge, where the system back gesture lives.
 */
export const SWIPE_ACTIVATION_X = 12;
export const SWIPE_FAIL_Y = 8;
export const SWIPE_EDGE_EXCLUSION = 20;
/** Right = reply in thread: commits once the row has moved 64 (Figma). */
export const SWIPE_REPLY_THRESHOLD = 64;
/** The Ask AI pill: 90 wide, 8 from the right ("Swipe to Ask AI"). */
export const SWIPE_ASK_AI_WIDTH = 90;
export const SWIPE_ASK_AI_INSET_RIGHT = 8;
/**
 * Left = Ask AI, "all the way across": the pill is fully uncovered at its 8
 * inset plus its 90 width, and it commits 12 past that, the same margin the
 * reply circle keeps (20 + 32 + 12 = 64). Figma's mid-swipe frame, at 104, is
 * still the tint.
 */
export const SWIPE_ASK_AI_THRESHOLD = SWIPE_ASK_AI_INSET_RIGHT + SWIPE_ASK_AI_WIDTH + 12;
/**
 * The affordances centre on the row (rows up to 119 tall); a
 * taller row centres them on its top this much instead, so they stay by the
 * words under the finger rather than drifting down a long message.
 */
export const SWIPE_CENTRE_MAX_HEIGHT = 120;
/** Past a threshold the row resists: it starts at this share of the finger and never gains more than the cap. */
export const SWIPE_RUBBER_BAND_FACTOR = 0.55;
export const SWIPE_RUBBER_BAND_MAX = 40;
/** The affordances grow from this scale as they are uncovered. */
export const SWIPE_REVEAL_SCALE = 0.6;
/** How long an affordance takes to change when the drag crosses its threshold. */
export const SWIPE_ARM_MS = DURATION.fast;
/** The reply circle: 32, 20 from the left, a 20 icon. */
export const SWIPE_REPLY_SIZE = 32;
export const SWIPE_REPLY_INSET_LEFT = 20;
export const SWIPE_REPLY_ICON_SIZE = ICON_SIZE.md;
/** The Ask AI pill: 36 tall, 10 / 12 padding, 6 between a 16 spark and the label. */
export const SWIPE_ASK_AI_HEIGHT = 36;
export const SWIPE_ASK_AI_PADDING_LEFT = 10;
export const SWIPE_ASK_AI_PADDING_RIGHT = 12;
export const SWIPE_ASK_AI_GAP = 6;
export const SWIPE_ASK_AI_ICON_SIZE = ICON_SIZE.sm;
/** Figma's accent-container-low (#fef1f0) is the accent at 10% over the row. */
export const SWIPE_ASK_AI_TINT_OPACITY = 0.1;

/**
 * Agent plan card (Figma "Room / Plan card", 27 Oct): the message card frame's
 * 4 rim of surface (radius 16) round a panel (radius 12). The panel's top pads 11 / 12 / 2,
 * 10 between the title and the tag; its steps pad 7 / 12 / 12, 1 apart, each
 * 5 above and below a 16 mark (2 down, 12 tick) 9 from its Body/Small words.
 * The note under the panel pads 9 / 11 / 6. The tag pads 8 / 2, radius 6.
 */
export const PLAN_CARD_RADIUS = RADIUS['2xl'];
export const PLAN_PANEL_RADIUS = RADIUS.xl;
export const PLAN_PADDING_X = 12;
export const PLAN_TOP_PADDING_TOP = 11;
export const PLAN_TOP_PADDING_BOTTOM = 2;
/** A folded panel is its top alone, so it closes with the top's own 11 for even padding. */
export const PLAN_FOLDED_PADDING_BOTTOM = PLAN_TOP_PADDING_TOP;
export const PLAN_TOP_GAP = 10;
export const PLAN_STEPS_PADDING_TOP = 7;
export const PLAN_STEPS_PADDING_BOTTOM = 12;
export const PLAN_STEP_GAP = 1;
export const PLAN_STEP_PADDING_Y = 5;
export const PLAN_STEP_MARK_GAP = 9;
export const PLAN_MARK_SIZE = 16;
export const PLAN_MARK_TOP = 2;
export const PLAN_MARK_ICON_SIZE = ICON_SIZE.xs;
/** An open step's ring, and the dot inside the running one. */
export const PLAN_MARK_RING = 1.5;
export const PLAN_MARK_DOT_SIZE = 6;
export const PLAN_TAG_RADIUS = RADIUS.md;
export const PLAN_TAG_PADDING_X = 8;
export const PLAN_TAG_PADDING_Y = 2;
export const PLAN_NOTE_PADDING_TOP = 9;
export const PLAN_NOTE_PADDING_BOTTOM = 6;
export const PLAN_NOTE_PADDING_X = 11;
/** The fold chevron that ends the note. */
export const PLAN_FOLD_ICON_SIZE = ICON_SIZE.sm;

/** Your own face is your initials on the identity colour, 12 on the 32 face and scaled with it elsewhere. */
export const SELF_FACE_INITIALS_SHARE = 12 / MESSAGE_AVATAR_SIZE;

/**
 * How the conversation lays out and writes a message, for every row drawn as one (the
 * conversation's own rows and find results), so they cannot drift apart.
 */
export const MESSAGE_ROW_STYLE = {
  paddingHorizontal: MESSAGE_PADDING_X,
  paddingVertical: MESSAGE_PADDING_Y,
  columnGap: MESSAGE_GAP,
} as const;
const MESSAGE_ROW_PRESSED_STYLE = { ...MESSAGE_ROW_STYLE, opacity: PRESSED_OPACITY } as const;

export const getMessageRowStyle = ({
  pressed,
}: PressableStateCallbackType): typeof MESSAGE_ROW_STYLE =>
  pressed ? MESSAGE_ROW_PRESSED_STYLE : MESSAGE_ROW_STYLE;

/**
 * The thread's rhythm, as Slack's: 8 above and below a message, so 16 between
 * two people (a person's next message keeps `CONTINUATION_GAP`); 10 beside the face.
 */
export const DENSE_ROW_PADDING_Y = 8;
export const DENSE_ROW_GAP = 10;
const DENSE_ROW_STYLE = {
  paddingHorizontal: MESSAGE_PADDING_X,
  paddingVertical: DENSE_ROW_PADDING_Y,
  columnGap: DENSE_ROW_GAP,
} as const;
const DENSE_ROW_PRESSED_STYLE = { ...DENSE_ROW_STYLE, opacity: PRESSED_OPACITY } as const;

export const getDenseRowStyle = ({
  pressed,
}: PressableStateCallbackType): typeof DENSE_ROW_STYLE =>
  pressed ? DENSE_ROW_PRESSED_STYLE : DENSE_ROW_STYLE;

/** The column the face sits in, as wide as the face. */
export const MESSAGE_AVATAR_COLUMN_STYLE = { width: MESSAGE_AVATAR_SIZE } as const;

/** A card that sits right under the header, with no words between. */
export const CARD_UNDER_HEADER_STYLE = { marginTop: CARD_UNDER_HEADER_OFFSET } as const;

/** The header line: the name, any tag, the time and marks, 6 apart. */
export const MESSAGE_HEADER_STYLE = { columnGap: MESSAGE_HEADER_GAP } as const;
/** Between a message's name line and its words, so the name reads apart from them. */
export const MESSAGE_NAME_TO_WORDS = 4;
/** The call card's and a find result's header line, as far above what follows (`mb-1` = 4). */
export const MESSAGE_HEADER_CLASS = 'mb-1 flex-row items-center';

/** The sender's name, the `h4` step in semibold, shrinking before anything after it does. */
export const MESSAGE_NAME_TEXT_CLASS =
  'min-w-0 shrink text-h4 font-spaces-semibold text-spaces-foreground';

/** Your own name, "You", in accent/mention (Figma "Room / Message"). */
export const MESSAGE_SELF_NAME_TEXT_CLASS =
  'min-w-0 shrink text-h4 font-spaces-semibold text-spaces-info-soft-foreground';

/**
 * The header's quiet text, the time: the `body-xs` step, a size under the
 * name's, so the two read apart at a glance.
 */
export const MESSAGE_META_TEXT_CLASS = 'text-body-xs font-spaces-normal text-spaces-subtle';
