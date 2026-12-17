/**
 * What the new design's card lists (Bookmarks, Drafts & Sent) draw that no
 * token or shared constant already says. Spacing is Tailwind classes on the
 * 4-pt grid; the card's frame, radii and face come from the conversation's
 * message cards.
 */

/** Air under the last card, above the bottom bar. */
export const CARD_LIST_END_GAP = 16;

/** A message shows two lines, as an Activity row does. */
export const CARD_BODY_LINES = 2;

/** A held card rises this much while its menu is open. */
export const CARD_LIFT_SCALE = 1.02;

/** A card with a two-line message, and the gap under it. */
export const CARD_ESTIMATED_HEIGHT = 144;

/**
 * The space a section header keeps around its line of text, above plus
 * below, so the list knows its height before drawing it: 16 + 8 under the
 * chips for the first, 4 + 8 between cards for the rest.
 */
export const CARD_SECTION_SPACE = { first: 24, rest: 12 } as const;
