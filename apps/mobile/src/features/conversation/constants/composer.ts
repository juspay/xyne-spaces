/** Typing bar and what opens from it: the "+" tray, schedule tray and pill, mentions card. */

import { DURATION, ICON_SIZE, RADIUS, TEXT_STEPS } from '@/src/design-system/tokens';

import { CONVERSATION_HEADER_RIM } from './conversation';

/**
 * Typing bar: one card 16 from the sides, so its edges line up with the
 * messages', with 8 above (a thread's reply bar has 16 above and below).
 * Unfocused it is one line: "+", the field and mic / Send. The field pads 10
 * above and below a `body` line; focused it pads 16 left, 3 right and grows
 * to six lines over the tool row.
 */
export const TYPING_BAR_PADDING_TOP = 8;
export const TYPING_BAR_LINE_HEIGHT = TEXT_STEPS.body.lineHeight;
export const TYPING_BAR_MAX_LINES = 6;
export const TYPING_BAR_FIELD_PADDING_Y = 10;
export const TYPING_BAR_FIELD_PADDING_LEFT = 16;
export const TYPING_BAR_FIELD_PADDING_RIGHT = 6;
const TYPING_BAR_FIELD_HEIGHT = TYPING_BAR_FIELD_PADDING_Y * 2 + TYPING_BAR_LINE_HEIGHT;
export const TYPING_BAR_ICON_SIZE = ICON_SIZE.md;
/**
 * The card's hairline edge, the header glass's rim, drawn inside its frame:
 * the card is the field plus this on each side.
 */
export const TYPING_BAR_CARD_BORDER = CONVERSATION_HEADER_RIM.width;
export const TYPING_BAR_CARD_HEIGHT = TYPING_BAR_FIELD_HEIGHT + TYPING_BAR_CARD_BORDER * 2;
export const TYPING_BAR_CARD_RADIUS = RADIUS['3xl'];
/** The card opens and closes on focus with a linear layout transition. */
export const TYPING_BAR_CARD_MORPH_MS = DURATION.fast;
/** Unfocused, "+" is a 36 tool sitting 6 inside the card's left edge, as mic / Send on the right. */
export const TYPING_BAR_PLUS_INSET = TYPING_BAR_FIELD_PADDING_RIGHT;
/** The mic and Send are 32 circles, 6 inside the field's right edge, so the card's edge shows around them. */
export const TYPING_BAR_MIC_SIZE = 32;
export const TYPING_BAR_SEND_SIZE = 32;
export const TYPING_BAR_SEND_ICON_SIZE = ICON_SIZE.md;
export const TYPING_BAR_STOP_ICON_SIZE = ICON_SIZE.xs;
export const TYPING_BAR_DICTATING_WIDTH = 128;
/**
 * The 32 controls sit on the field's last line, centred on it: on one line
 * that centres them in the 42 field, and on more it keeps them at the bottom
 * edge. This is how far each hangs below the line.
 */
export const TYPING_BAR_TRAILING_DROP = (TYPING_BAR_SEND_SIZE - TYPING_BAR_LINE_HEIGHT) / 2;
/** Space the text keeps from the trailing control. */
export const TYPING_BAR_TRAILING_GUTTER = 4;
/** The mic / Send swap: the incoming control grows from 60% as it fades in. */
export const TYPING_BAR_MORPH_MS = DURATION.fast;
export const TYPING_BAR_MORPH_SCALE = 0.6;

/*
 * Typing bar, focused: the pill opens into a card. The text keeps 16 on both
 * sides, and under it, 8 below the text, a row of 36 tools whose 20 glyphs
 * start on the text's edge, with mic / Send 6 inside the card's bottom right
 * corner as in the pill.
 */
export const TYPING_BAR_CARD_PADDING_BOTTOM = TYPING_BAR_FIELD_PADDING_RIGHT;
export const TYPING_BAR_TOOL_SIZE = 36;
export const TYPING_BAR_TOOL_GAP = 4;
/** Pulls the row left by a button's inner padding, so the first glyph sits on the text's edge. */
export const TYPING_BAR_TOOL_GLYPH_INSET = (TYPING_BAR_TOOL_SIZE - TYPING_BAR_ICON_SIZE) / 2;
/**
 * Stretches a 36 tool's touch area to 44 tall; sideways only to half the gap,
 * so neighbours' touch areas meet rather than overlap.
 */
export const TYPING_BAR_TOOL_HIT_SLOP = {
  top: (44 - TYPING_BAR_TOOL_SIZE) / 2,
  bottom: (44 - TYPING_BAR_TOOL_SIZE) / 2,
  left: TYPING_BAR_TOOL_GAP / 2,
  right: TYPING_BAR_TOOL_GAP / 2,
} as const;
/** The hairline before the formatting strip's close. */
export const TYPING_BAR_FORMAT_DIVIDER_HEIGHT = 20;
/** The strip fades out over its last 16 before mic / Send; its end scrolls clear of the fade. */
export const TYPING_BAR_FORMAT_FADE_WIDTH = 16;
/** Tools ⇄ formatting: the incoming row grows from 96% as it fades in. */
export const TYPING_BAR_TOOLS_SWAP_MS = DURATION.fast;
/**
 * Longest the emoji tool waits for the keyboard to go before opening the
 * sheet: the wait can miss the hide and never settle, which would leave the
 * button dead.
 */
export const TYPING_BAR_EMOJI_KEYBOARD_WAIT_MS = 350;
export const TYPING_BAR_TOOLS_SWAP_SCALE = 0.96;

/**
 * How long the typing bar takes to settle after it grows or shrinks (its
 * height eases), before the list scrolls its newest message above it.
 */
export const TYPING_BAR_SETTLE_MS = 220;

/*
 * Typing bar: edit / also send / attachments, in the conversation's own language:
 * 32 rows over the field, 16 in from the sides like the bar, and 56 tiles
 * inside the field.
 */
/** The "Editing message" strip and the "Also send" row: 32 tall, a 16 icon or 18 check 8 from the words. */
export const TYPING_BAR_STRIP_HEIGHT = 32;
export const TYPING_BAR_STRIP_ICON_SIZE = ICON_SIZE.sm;
export const TYPING_BAR_STRIP_GAP = 8;
/** Stretches a 32 row's touch area to 44. */
export const TYPING_BAR_STRIP_HIT_SLOP = (44 - TYPING_BAR_STRIP_HEIGHT) / 2;
/** The edit strip grows in from 96% as it fades. */
export const TYPING_BAR_STRIP_ENTER_MS = DURATION.fast;
export const TYPING_BAR_STRIP_EXIT_MS = DURATION.fast;
export const TYPING_BAR_STRIP_SCALE = 0.96;
/** Attachment tiles: 56 square, radius 12, 8 apart, 10 below the field's top and 16 from its sides. */
export const TYPING_BAR_ATTACHMENT_SIZE = 56;
export const TYPING_BAR_ATTACHMENT_RADIUS = RADIUS.xl;
export const TYPING_BAR_ATTACHMENT_GAP = 8;
export const TYPING_BAR_ATTACHMENT_PADDING_TOP = 10;
/** A video tile's play badge: a 20 circle, 6 in from the bottom left, with a 12 triangle. */
export const TYPING_BAR_ATTACHMENT_PLAY_SIZE = 20;
export const TYPING_BAR_ATTACHMENT_PLAY_ICON_SIZE = ICON_SIZE.xs;
export const TYPING_BAR_ATTACHMENT_PLAY_INSET = 6;
/** A file chip: 56 tall, 8 / 12 padding, a 20 icon 8 from a name of at most 168. */
export const TYPING_BAR_FILE_CHIP_PADDING_Y = 8;
export const TYPING_BAR_FILE_CHIP_PADDING_X = 12;
export const TYPING_BAR_FILE_CHIP_ICON_SIZE = ICON_SIZE.md;
export const TYPING_BAR_FILE_CHIP_GAP = 8;
export const TYPING_BAR_FILE_CHIP_NAME_MAX_WIDTH = 168;
/** Remove: a 20 circle hanging 6 past the top right corner, a 12 cross, a 2 ring in the field's colour. */
export const TYPING_BAR_ATTACHMENT_REMOVE_SIZE = 20;
export const TYPING_BAR_ATTACHMENT_REMOVE_OFFSET = 6;
export const TYPING_BAR_ATTACHMENT_REMOVE_ICON_SIZE = ICON_SIZE.xs;
export const TYPING_BAR_ATTACHMENT_REMOVE_RING = 2;
export const TYPING_BAR_ATTACHMENT_REMOVE_HIT_SLOP = (44 - TYPING_BAR_ATTACHMENT_REMOVE_SIZE) / 2;
/** Retry on a failed upload: a 24 circle with a 12 arrow. */
export const TYPING_BAR_ATTACHMENT_RETRY_SIZE = 24;
export const TYPING_BAR_ATTACHMENT_RETRY_ICON_SIZE = ICON_SIZE.xs;
export const TYPING_BAR_ATTACHMENT_RETRY_HIT_SLOP = (44 - TYPING_BAR_ATTACHMENT_RETRY_SIZE) / 2;
/** An uploading or failed tile shows through at half strength. */
export const TYPING_BAR_ATTACHMENT_PENDING_OPACITY = 0.5;

/**
 * Schedule tray and scheduled pill (Figma draws neither): the "+" tray's card
 * and rows for the choices; the confirm step's line sits in a section card,
 * 16 around (a row's 54 for one line), over a 48 rounded Schedule button
 * and a 48 Back text button 4 apart. The pill sits 8 above the field, in line
 * with it: 32 tall, 12 in, a 14 clock and chevron 6 from the words.
 */
export const SCHEDULE_TRAY_SUMMARY_PADDING_X = 16;
export const SCHEDULE_TRAY_SUMMARY_PADDING_Y = 16;
export const TRAY_ACTION_BUTTON_HEIGHT = 48;
export const SCHEDULE_TRAY_ACTIONS_GAP = 4;
/** The steps swap by fading and growing in, from a little smaller. */
export const SCHEDULE_TRAY_STEP_MS = DURATION.fast;
export const SCHEDULE_TRAY_STEP_SCALE = 0.97;
/**
 * Where "Custom…" starts: the next quarter hour at least 15 minutes away, so
 * Continue works at once (the classic starts one minute out, often past by the tap).
 */
export const SCHEDULE_TRAY_CUSTOM_LEAD_MINUTES = 15;
export const SCHEDULE_TRAY_CUSTOM_STEP_MINUTES = 15;
export const SCHEDULED_PILL_HEIGHT = 32;
export const SCHEDULED_PILL_PADDING_X = 12;
export const SCHEDULED_PILL_GAP = 6;
export const SCHEDULED_PILL_ICON_SIZE = ICON_SIZE.xs;
/** Pulls the pill 4 into the typing bar's 8 column gap, so it sits 4 above the card. */
export const SCHEDULED_PILL_MARGIN_BOTTOM = -4;

/**
 * Mentions card: the @ / # suggestions, floating 8 above the typing bar and 16
 * in from its sides (the bar's own padding). Figma draws only the inserted
 * chip, so this is the "+" tray's card language: radius 24, 6 inside, rows at
 * least 54 tall whose 18 highlight is concentric with the card, a 32 face or
 * icon circle 12 from the words. It shows at most four and a half rows (the
 * half row hints at the scroll) and never more than 30% of the space above the
 * keyboard.
 */
/** How long typing must pause before the suggestion count is spoken. */
export const MENTIONS_CARD_ANNOUNCE_DELAY_MS = 600;
export const MENTIONS_CARD_GAP = 8;
export const MENTIONS_CARD_SIDE_INSET = 16;
export const MENTIONS_CARD_RADIUS = RADIUS['3xl'];
export const MENTIONS_CARD_PADDING = 6;
export const MENTIONS_CARD_ROW_HEIGHT = 54;
export const MENTIONS_CARD_ROW_RADIUS = MENTIONS_CARD_RADIUS - MENTIONS_CARD_PADDING;
export const MENTIONS_CARD_ROW_PADDING_X = 10;
export const MENTIONS_CARD_ROW_GAP = 12;
export const MENTIONS_CARD_LEADING_SIZE = 32;
export const MENTIONS_CARD_ICON_SIZE = ICON_SIZE.sm;
export const MENTIONS_CARD_MAX_ROWS = 4.5;
export const MENTIONS_CARD_MAX_SHARE = 0.3;
/** It rises 8 and grows from 98% as it fades in. */
export const MENTIONS_CARD_ENTER_MS = DURATION.fast;
export const MENTIONS_CARD_EXIT_MS = DURATION.fast;
export const MENTIONS_CARD_ENTER_OFFSET = 8;
export const MENTIONS_CARD_ENTER_SCALE = 0.98;
