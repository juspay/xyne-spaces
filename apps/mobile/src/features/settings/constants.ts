/*
 * The Settings pages' layout, in dp. A page is a profile block over cards of
 * rows; each row leads with a small coloured icon tile.
 */

/** The page's side padding: how far its cards sit from the screen's edges. */
export const SETTINGS_PAGE_PADDING_X = 12;
/** The main page starts this far below the status bar; the header's buttons float over it. */
export const SETTINGS_PAGE_TOP = 12;
/** The gap between two cards. */
export const SETTINGS_CARD_GAP = 12;
export const SETTINGS_CARD_RADIUS = 16;

/** A row with a subtitle, and one without. */
export const SETTINGS_ROW_HEIGHT = 60;
export const SETTINGS_ROW_HEIGHT_SINGLE = 50;
/** From the card's edge to the tile, and from the tile to the text. */
export const SETTINGS_ROW_INSET = 18;
/** Between the text and the card's far edge, or whatever sits at the row's end. */
export const SETTINGS_ROW_END_INSET = 20;
export const SETTINGS_TITLE_SIZE = 16;
export const SETTINGS_SUBTITLE_SIZE = 13;
export const SETTINGS_SUBTITLE_GAP = 4;

export const SETTINGS_TILE_SIZE = 28;
export const SETTINGS_TILE_RADIUS = 10;
/** The glyph on a tile. Line icons sit smaller than the tile's filled glyphs would, to weigh the same. */
export const SETTINGS_TILE_GLYPH = 18;

/*
 * The profile block: the avatar, the name under it, and a line under that.
 * Positions are from the block's top.
 */
export const SETTINGS_PROFILE_HEIGHT = 188;
export const SETTINGS_AVATAR_TOP = 26;
export const SETTINGS_AVATAR_SIZE = 90;
export const SETTINGS_NAME_TOP = 126.33;
export const SETTINGS_NAME_SIZE = 22;
/** The name's line: it runs down to where the subtitle starts. */
export const SETTINGS_NAME_LINE_HEIGHT = 156 - SETTINGS_NAME_TOP;
export const SETTINGS_PROFILE_SUBTITLE_SIZE = 13;

export const SETTINGS_FOOTER_TEXT_SIZE = 14;

/** A card's own heading, inside the card above its rows. */
export const SETTINGS_SECTION_HEADER_HEIGHT = 40;
export const SETTINGS_SECTION_HEADER_TOP = 15;
export const SETTINGS_SECTION_HEADER_SIZE = 14;
/** Text that starts at the card's edge rather than after a tile: headers, inputs, footnotes. */
export const SETTINGS_TEXT_INSET = 20;
export const SETTINGS_INPUT_HEIGHT = 50;
/** The note under a card. */
export const SETTINGS_FOOTNOTE_SIZE = 14;
export const SETTINGS_FOOTNOTE_TOP = 8;
