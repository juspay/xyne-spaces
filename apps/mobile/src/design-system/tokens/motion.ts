/** How things move, and how they answer a touch. */

/**
 * Reanimated configs, so everything in the app moves alike. `snappy` follows
 * a finger (the tab pill, toggles); `gentle` is for bigger moves with no
 * bounce (sheets, trays); `fast` is for fades and colour changes.
 */
export const ANIMATION_CONFIG = {
  snappy: { duration: 260, dampingRatio: 0.85 },
  gentle: { duration: 400, dampingRatio: 1 },
  fast: { duration: 150 },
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
