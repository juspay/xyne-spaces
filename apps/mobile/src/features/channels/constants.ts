import { DURATION, ICON_SIZE } from '@/src/design-system/tokens';

/**
 * Row metrics.
 *
 * Fixed rather than measured: the section body animates its height from the
 * row count, which only works while a row is one known size.
 */
export const CHANNEL_ROW_HEIGHT = 56;
export const CHANNEL_ROW_PADDING_X = 16;
/** Rows drawn beyond each edge of the screen, so a fling does not outrun them. */
export const CHANNEL_ROWS_OVERSCAN = 12;

/** The slot the channel glyph sits in. */
export const CHANNEL_ICON_SLOT = 40;
export const CHANNEL_ICON_GLYPH = ICON_SIZE.md;
export const CHANNEL_ICON_GAP = 12;

export const CHANNEL_META_TOP = 5;
export const CHANNEL_BADGE_GAP = 4;
export const CHANNEL_BADGE_SIZE = 21;
export const CHANNEL_BADGE_PADDING_X = 6;
export const CHANNEL_META_ICON_SIZE = ICON_SIZE.sm;

/** A section's title row. */
export const SECTION_HEADER_HEIGHT = 44;
export const SECTION_CHEVRON_SIZE = ICON_SIZE.sm;
export const SECTION_MORE_ICON_SIZE = ICON_SIZE.md;

/** Spring-free: a fixed-duration ease reads the same at any row count. */
export const SECTION_TOGGLE_MS = DURATION.normal;
