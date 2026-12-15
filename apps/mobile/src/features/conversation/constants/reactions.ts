/** Reactions and long press: reaction chips, who-reacted card, target highlight, hold menu. */

import { ICON_SIZE, RADIUS } from '@/src/design-system/tokens';

/**
 * Reactions: 26 tall pills, radius 13, a 16 emoji on a 22 line, 5 before the
 * 12 count, 4 between pills. The add pill ending the row is 32 wide with a 16 plus.
 */
export const REACTION_CHIP_HEIGHT = 26;
export const REACTION_CHIP_RADIUS = REACTION_CHIP_HEIGHT / 2;
export const REACTION_CHIP_PADDING_X = 8;
export const REACTION_CHIP_GAP = 4;
export const REACTION_CHIP_INNER_GAP = 5;
export const REACTION_EMOJI_SIZE = 16;
export const REACTION_EMOJI_LINE_HEIGHT = 22;
export const ADD_REACTION_CHIP_WIDTH = 32;
export const ADD_REACTION_ICON_SIZE = ICON_SIZE.sm;

/**
 * Who reacted (a floating card): radius 32, 19 from the
 * screen sides and 35 from its bottom, padded 16 / 12 / 12, 16 between the
 * tab row and the people. The tab row is inset 4 more: tabs 36 tall, radius
 * 12, 13 padding, 6 between a 14/20 emoji and the 14/18 count, 8 apart, then
 * a 36 close plate with a 16 cross. People are 64 rows, 12 padding, 12
 * between a 40 face, the name and a 22/28 emoji.
 */
export const REACTIONS_CARD_RADIUS = 32;
export const REACTIONS_CARD_SIDE_INSET = 19;
export const REACTIONS_CARD_BOTTOM_GAP = 35;
/** The card never reaches higher than this below the status bar. */
export const REACTIONS_CARD_TOP_GAP = 20;
export const REACTIONS_CARD_PADDING_TOP = 16;
export const REACTIONS_CARD_PADDING_X = 12;
export const REACTIONS_CARD_PADDING_BOTTOM = 12;
export const REACTIONS_CARD_GAP = 16;
export const REACTIONS_TABS_PADDING_X = 4;
export const REACTIONS_TABS_GAP = 8;
export const REACTIONS_TAB_HEIGHT = 36;
export const REACTIONS_TAB_RADIUS = RADIUS.xl;
export const REACTIONS_TAB_PADDING_X = 13;
export const REACTIONS_TAB_INNER_GAP = 6;
export const REACTIONS_TAB_EMOJI_SIZE = 14;
export const REACTIONS_TAB_EMOJI_LINE_HEIGHT = 20;
export const REACTIONS_CLOSE_SIZE = 36;
export const REACTIONS_CLOSE_ICON_SIZE = ICON_SIZE.sm;
export const REACTIONS_ROW_HEIGHT = 64;
export const REACTIONS_ROW_PADDING_X = 12;
export const REACTIONS_ROW_GAP = 12;
export const REACTIONS_AVATAR_SIZE = 40;
export const REACTIONS_EMOJI_SIZE = 22;
export const REACTIONS_EMOJI_LINE_HEIGHT = 28;
/**
 * The message you arrived at from Activity or a notification ("lit: the
 * message you came for"): a steady container-orange-low fill. No
 * token carries it, so it is a light / dark pair; the dark one keeps the same
 * warm cast a step above the dark background.
 */
export const TARGET_HIGHLIGHT_FILL = { light: '#fbf4ee', dark: '#2a2119' } as const;
/** The fill eases in rather than snapping on as the row lands. */
export const TARGET_HIGHLIGHT_FADE_MS = 200;

/**
 * Hold menu (Figma "Hold a message"): a reaction rail above the lifted
 * message and an action card below it, all three inset 11 from the screen
 * edges with radius 20, 8 apart. The rail's six emoji share its width equally
 * (44 tall) before the 36 "more" plate. Rows are a fixed height so the card's
 * height is known without measuring, which the placement math relies on.
 */
export const HOLD_EDGE_INSET = 8;
export const HOLD_SIDE_INSET = 11;
export const HOLD_BLOCK_GAP = 8;
export const HOLD_RADIUS = 20;
export const HOLD_RAIL_HEIGHT = 54;
export const HOLD_RAIL_PADDING = 5;
export const HOLD_REACTION_SIZE = 44;
export const HOLD_REACTION_EMOJI_SIZE = 22;
export const HOLD_MORE_SIZE = 36;
export const HOLD_MORE_ICON_SIZE = 18;
export const HOLD_MENU_PADDING = 8;
export const HOLD_MENU_ROW_HEIGHT = 46;
export const HOLD_MENU_ROW_PADDING_X = 10;
export const HOLD_MENU_ROW_RADIUS = RADIUS.xl;
export const HOLD_MENU_ROW_GAP = 12;
export const HOLD_MENU_ICON_SIZE = ICON_SIZE.md;
/**
 * Figma "Shadow / Pop": 0 / 1 blur 3 at 5% and 0 / 6 blur 18 at 10% black.
 * The hold menu's reaction rail and action card float on it.
 */
export const HOLD_SHADOW =
  '0px 1px 3px 0px rgba(0, 0, 0, 0.05), 0px 6px 18px 0px rgba(0, 0, 0, 0.10)';
/** The rail's quick reactions (Figma "Hold a message"), the conversation UI's own set. */
export const HOLD_QUICK_REACTIONS = ['👍', '🎯', '❤️', '👀', '🙏', '🔥'] as const;
/**
 * The lifted message (Figma "The message, lifted"): 0 / 6 blur 18 at 10% and
 * 0 / 1 blur 3 at 5% black. It is as wide as the rail and the menu, so the
 * three line up.
 */
export const HOLD_CARD_SHADOW =
  '0px 6px 18px 0px rgba(0, 0, 0, 0.10), 0px 1px 3px 0px rgba(0, 0, 0, 0.05)';
/** The lifted message may take at most this share of the free height. */
export const HOLD_MAX_CARD_SHARE = 0.4;
/** A scrolling menu never shrinks below this many rows. */
export const HOLD_MIN_MENU_ROWS = 3;
/** With reduced motion the menu fades in this quickly instead of rising into place. */
export const HOLD_REDUCED_MOTION_MS = 80;
/** The rail rises this far into place and the menu drops it, each growing from its start scale. */
export const HOLD_ENTER_OFFSET = 10;
export const HOLD_RAIL_ENTER_SCALE = 0.92;
export const HOLD_MENU_ENTER_SCALE = 0.96;
/** Focus moves to the first item this long after the enter animation ends. */
export const HOLD_FOCUS_SETTLE_MS = 50;
/** Android draws the menu in the screen's own window, so it must out-stack the headers and composer. */
export const HOLD_ANDROID_Z_INDEX = 11000;
