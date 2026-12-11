/*
 * Sizes from Telegram Android 13.1.1's chats search (FragmentSearchField,
 * SearchTabsAndFiltersLayout and ViewPagerFixed's bubble tabs).
 */

/** The top row: the field, the filters button and Cancel. */
export const SEARCH_HEADER_HEIGHT = 48;
/** The rows keep this far from the screen's sides. */
export const SEARCH_HEADER_INSET_X = 11;
/** The field's glass, fully round. */
export const SEARCH_FIELD_HEIGHT = 40;

/** The tabs' glass, fully round, as tall as the field; and the room above and below it. */
export const SEARCH_TABS_PILL_HEIGHT = 40;
export const SEARCH_TABS_GAP_ABOVE = 4.67;
export const SEARCH_TABS_GAP_BELOW = 6.67;
/** The tabs row under the top row: 8.67 between the field and the tabs' glass. */
export const SEARCH_TABS_HEIGHT =
  SEARCH_TABS_GAP_ABOVE + SEARCH_TABS_PILL_HEIGHT + SEARCH_TABS_GAP_BELOW;
