/** Channel info screen. */

import { DURATION, ICON_SIZE, RADIUS } from '@/src/design-system/tokens';

/**
 * Channel info: the grouped look — a grey screen with white cards. Under a
 * glass bar of back and more, who this is sits centred: a 96 round face, its
 * name and a line under it (placed by `model/channel-info-collapse`). Then a
 * row of action plates (54 tall, radius 16, 7 apart, 14 from the sides) and
 * cards 12 from the sides (radius 16, rows padded 18).
 */
export const CHANNEL_INFO_FACE_SIZE = 96;
/** A group or channel's glyph in that face: sized to the face, not an icon step. */
export const CHANNEL_INFO_TILE_ICON_SIZE = 44;
/** The name and the line under it keep this far from the sides, clear of the bar's buttons. */
export const CHANNEL_INFO_NAME_INSET_X = 56;
export const CHANNEL_INFO_NAME_LINE_HEIGHT = 24;
export const CHANNEL_INFO_SUBTITLE_LINE_HEIGHT = 18;
/** The description under the line: 15 text, 6 under it, at most 3 lines, 24 from the sides. */
export const CHANNEL_INFO_DESCRIPTION_GAP = 6;
export const CHANNEL_INFO_DESCRIPTION_LINE_HEIGHT = 20;
export const CHANNEL_INFO_DESCRIPTION_MAX_LINES = 3;
export const CHANNEL_INFO_DESCRIPTION_INSET_X = 24;
/** The presence dot on a person's face: 18 with a 3 ring in the screen colour. */
export const CHANNEL_INFO_PRESENCE_SIZE = 18;
export const CHANNEL_INFO_PRESENCE_RING = 3;
export const CHANNEL_INFO_STATUS_EMOJI_SIZE = 16;

/** The plates sit 8 into their 84 zone; the first card's 12 gap is the room under them. */
export const CHANNEL_INFO_ACTIONS_PADDING_TOP = 8;
export const CHANNEL_INFO_ACTIONS_INSET_X = 14;
export const CHANNEL_INFO_ACTION_HEIGHT = 64;
export const CHANNEL_INFO_ACTION_GAP = 7;
export const CHANNEL_INFO_ACTION_RADIUS = RADIUS['2xl'];
/** The icon sits a third of the way down, its label close under it and near the bottom. */
export const CHANNEL_INFO_ACTION_PADDING_TOP = 12;
export const CHANNEL_INFO_ACTION_ICON_SIZE = ICON_SIZE.md;
export const CHANNEL_INFO_ACTION_INNER_GAP = 6;
export const CHANNEL_INFO_ACTION_LABEL_LINE_HEIGHT = 14;
/** The Call plate's chevron, 2 after its label. */
export const CHANNEL_INFO_ACTION_CHEVRON_SIZE = ICON_SIZE.xs;
export const CHANNEL_INFO_ACTION_CHEVRON_GAP = 2;
/** A press: in to 96% fast, back out with a little overshoot. */
export const CHANNEL_INFO_ACTION_PRESSED_SCALE = 0.96;
export const CHANNEL_INFO_ACTION_PRESS_IN_MS = DURATION.instant;
export const CHANNEL_INFO_ACTION_PRESS_OUT_MS = DURATION.slow;
export const CHANNEL_INFO_ACTION_PRESS_OVERSHOOT = 5;

export const CHANNEL_INFO_CARD_INSET_X = 12;
export const CHANNEL_INFO_CARD_RADIUS = RADIUS['2xl'];
export const CHANNEL_INFO_CARD_GAP = 12;
/** A titled card: 20 above its 14 title, 8 between the title and the card, the title 4 in. */
export const CHANNEL_INFO_GROUP_GAP = 20;
export const CHANNEL_INFO_GROUP_TITLE_GAP = 8;
export const CHANNEL_INFO_GROUP_TITLE_INSET_X = 4;
/** The members row: 28 faces, each 6 into the last. */
export const CHANNEL_INFO_MEMBER_FACE_SIZE = 28;
export const CHANNEL_INFO_MEMBER_FACE_OVERLAP = 6;
export const CHANNEL_INFO_PADDING_BOTTOM = 24;
/** A detail line: its value over a 13 caption, padded 10 above and below. */
export const CHANNEL_INFO_DETAIL_PADDING_Y = 10;
export const CHANNEL_INFO_ROW_HEIGHT = 48;
export const CHANNEL_INFO_ROW_PADDING_X = 18;
export const CHANNEL_INFO_ROW_GAP = 14;
export const CHANNEL_INFO_ROW_ICON_SIZE = ICON_SIZE.md;
export const CHANNEL_INFO_ROW_CHEVRON_SIZE = ICON_SIZE.sm;
/** The members' faces the model keeps: at most three. */
export const CHANNEL_INFO_MAX_FACES = 3;

/** The line under the name changes by sliding 6 up and fading, the new one rising 6 into place. */
export const CHANNEL_INFO_SUBTITLE_SWAP_SHIFT = 6;
export const CHANNEL_INFO_SUBTITLE_SWAP_MS = DURATION.slow;
