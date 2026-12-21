/** How things move, and how they answer a touch. */

/**
 * How long things take, in ms. `instant` for a press or a flash; `fast` for
 * fades and colour changes; `normal` for a morph or a small move; `slow` for
 * a larger move; `slower` for something crossing the screen. Delays, timeouts
 * and long-press holds aren't motion and don't use these.
 */
export const DURATION = {
  instant: 80,
  fast: 150,
  normal: 220,
  slow: 300,
  slower: 400,
} as const;

/**
 * Reanimated configs, so everything in the app moves alike. `snappy` follows
 * a finger (the tab pill, toggles); `gentle` is for bigger moves with no
 * bounce (sheets, trays); `fast` is for fades and colour changes.
 */
export const ANIMATION_CONFIG = {
  snappy: { duration: 260, dampingRatio: 0.85 },
  gentle: { duration: DURATION.slower, dampingRatio: 1 },
  fast: { duration: DURATION.fast },
} as const;

/**
 * A held row or plain button fades to `opacity-pressed`; anything unusable is
 * `opacity-disabled`. A scrim is the `backdrop` colour at `scrim` behind a
 * tray or over a photo, and at `scrim-strong` where the page must recede
 * further (the quick-actions menu in dark).
 */
export const OPACITY = {
  pressed: 0.6,
  disabled: 0.5,
  scrim: 0.2,
  'scrim-strong': 0.5,
} as const;

/** A filled button shrinks a little while held, instead of fading. */
export const PRESSED_SCALE = 0.97;
