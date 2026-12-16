import { Easing, type WithTimingConfig } from 'react-native-reanimated';

import { DURATION } from '@/src/design-system';

/** The row the header's buttons and title sit in, below the status bar. */
export const GLASS_HEADER_BAR_HEIGHT = 56;

/** How far the fading backdrop reaches past the bar, so its fade ends below the buttons. */
export const GLASS_HEADER_BACKDROP_EXTRA = 6;

/** Space between a button and the screen edge. */
export const GLASS_HEADER_EDGE_INSET = 6;

/** Space kept between the centred title and the buttons on either side. */
export const GLASS_HEADER_TITLE_INSET = 60;

/** How much of the screen's background lies over the blur behind the header. */
export const GLASS_HEADER_TINT_ALPHA = 160 / 255;

/**
 * The title and the backdrop come in together, on a flag rather than with the
 * scroll: once the content's own heading has gone under the bar, they ease in
 * over this long, and back out when it returns.
 */
export const GLASS_HEADER_REVEAL = {
  duration: DURATION.slower,
  easing: Easing.bezier(0.23, 1, 0.32, 1),
} satisfies WithTimingConfig;
