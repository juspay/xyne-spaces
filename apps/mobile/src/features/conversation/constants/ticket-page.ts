/** Ticket page: bar, overview rows, sections. */

import { ICON_SIZE, RADIUS } from '@/src/design-system/tokens';

/**
 * Ticket page: a 52 bar, padding 12, with the
 * 36 back button round a 24 icon and the 14 mono number centred; the Overview /
 * Thread pill under it. The overview is padded 8 on top and 16 at the sides:
 * the 24 title, 16 above 44 tall property rows (a 96 label 12 from its value),
 * then 24 above each section, its heading 8 above its body.
 */
export const TICKET_PAGE_BAR_HEIGHT = 52;
export const TICKET_PAGE_BAR_PADDING_X = 12;
export const TICKET_PAGE_BUTTON_ICON_SIZE = ICON_SIZE.lg;
export const TICKET_PAGE_TABS_WIDTH = 200;
export const TICKET_PAGE_TABS_PADDING_BOTTOM = 8;
export const TICKET_PAGE_PADDING_TOP = 8;
export const TICKET_PAGE_PADDING_X = 16;
export const TICKET_PAGE_TITLE_GAP = 16;
export const TICKET_PAGE_ROW_HEIGHT = 44;
export const TICKET_PAGE_ROW_GAP = 12;
/** The labels row pads its 26 pills to the 44 row, so a wrapped second line keeps the same air. */
export const TICKET_PAGE_WRAP_PADDING_Y = 9;
export const TICKET_PAGE_LABEL_WIDTH = 96;
/** Between a value's mark (status ring, priority bars, face) and its words, and between label pills. */
export const TICKET_PAGE_VALUE_GAP = 8;
export const TICKET_PAGE_FACE_SIZE = 24;
export const TICKET_PAGE_FACE_RADIUS = 8;
export const TICKET_PAGE_PILL_HEIGHT = 26;
export const TICKET_PAGE_PILL_PADDING_X = 10;
export const TICKET_PAGE_SECTION_GAP = 24;
export const TICKET_PAGE_HEADING_GAP = 8;
/** "Talked about in": a 48 tall, radius 16 row, padding 12, a 16 hashtag 10 from the name, a 16 chevron. */
export const TICKET_PAGE_CHANNEL_HEIGHT = 48;
export const TICKET_PAGE_CHANNEL_RADIUS = RADIUS['2xl'];
export const TICKET_PAGE_CHANNEL_PADDING_X = 12;
export const TICKET_PAGE_CHANNEL_GAP = 10;
export const TICKET_PAGE_CHANNEL_ICON_SIZE = ICON_SIZE.sm;
