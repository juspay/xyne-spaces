/**
 * Raw color scales for the Spaces design.
 *
 * The only file in the app allowed to hold a color literal. Roles are
 * written in terms of these, so re-palleting is a change here rather
 * than a sweep through every role.
 *
 * Stops are numbered on the usual 0-950 ramp and added as the design
 * needs them, so a later addition slots in without renumbering what
 * exists.
 */
/**
 * A true grey ramp: every stop has equal red, green and blue.
 *
 * The previous one carried 3-21 points more blue than red at each stop,
 * which is why dark surfaces read as faintly navy rather than black. These
 * are the same stops with the hue taken out — each one keeps the perceived
 * lightness (CIE L*) it already had, so nothing in the UI shifts in weight,
 * only in cast. `900` is the bar's `#181818`, which the whole ramp is now
 * anchored to.
 */
export const neutral = {
  0: '#ffffff',
  50: '#f8f8f8',
  100: '#f2f2f2',
  200: '#e5e5e5',
  300: '#cfcfcf',
  /** An empty-state drawing's outline on the light page. */
  350: '#bcbcbc',
  400: '#9b9b9b',
  /** An empty-state drawing's outline on the dark page. */
  450: '#8b8b8b',
  500: '#727272',
  600: '#595959',
  /** An empty-state drawing's inner lines on the dark page. */
  650: '#4d4d4d',
  700: '#3c3c3c',
  800: '#222222',
  900: '#181819',
  /** An empty-state drawing's top face on the dark page: a step under the page. */
  925: '#111111',
  950: '#0c0c0c',
} as const;

/** Kept for palettes that want a blue accent; the default theme uses coral. */
export const blue = {
  50: '#e6f0fc',
  /** A code block's function names on the dark page, where `550` is too deep to read. */
  300: '#8ab4f8',
  500: '#2f7cf6',
  /** The conversation's mention blue, between the two accent stops. */
  550: '#1a73e8',
  600: '#1d6ae5',
  900: '#1b2a40',
} as const;

/** Mentions of the viewer. */
export const orange = {
  100: '#fceede',
  300: '#f0a35e',
  700: '#c2610c',
  900: '#3a2614',
} as const;

/** A code block's keywords: Figma's light syntax purple (`700`), with a dark-page twin. */
export const purple = {
  300: '#c3a6ec',
  700: '#673d9e',
} as const;

/** The viewer's own avatar. */
export const indigo = {
  500: '#5e6ad2',
} as const;

/** The default theme's accent: unread badges, the compose button. */
export const coral = {
  /** The accent's hue tuned to read as text on the dark page. */
  400: '#e07a73',
  500: '#F0716A',
  /** The accent's hue tuned to read as text on the light page. */
  600: '#c9524b',
  /** The accent see-through, 31 of 255: a chosen tab's pill. */
  tint: 'rgba(240, 113, 106, 0.122)',
} as const;

/** Finished, done: Figma's Container/Positive (`100`) and Text/Positive (`700`), with dark-page twins. */
export const green = {
  100: '#e0f5e4',
  300: '#7fd49a',
  /** Figma's Indicator/Positive: the online and ready dots, and a green filled button. */
  500: '#3fa362',
  700: '#317a4a',
  900: '#1b3324',
} as const;

/** Blocked or urgent: Figma's Error/Text, a ticket's red ring and priority bars. */
export const red = {
  500: '#d0453b',
} as const;

/**
 * Black and white at a fixed opacity, keyed by that opacity in percent: for
 * what has to show the surface beneath it, like a press highlight or a shadow.
 */
export const black = {
  /** Raised glass's bottom hairline. */
  2.5: 'rgba(0, 0, 0, 0.025)',
  6: 'rgba(0, 0, 0, 0.06)',
  /** Raised glass's top hairline. */
  7: 'rgba(0, 0, 0, 0.067)',
  12: 'rgba(0, 0, 0, 0.125)',
  /** Raised glass's shadow. */
  15: 'rgba(0, 0, 0, 0.15)',
  100: '#000000',
} as const;

export const white = {
  2: 'rgba(255, 255, 255, 0.016)',
  /** Raised glass's hairlines on the dark page: the top, then the bottom. */
  2.4: 'rgba(255, 255, 255, 0.024)',
  2.7: 'rgba(255, 255, 255, 0.027)',
  /** The tab bar's bottom hairline on the dark page. */
  7: 'rgba(255, 255, 255, 0.067)',
  8: 'rgba(255, 255, 255, 0.08)',
  12: 'rgba(255, 255, 255, 0.125)',
  16: 'rgba(255, 255, 255, 0.157)',
  100: '#ffffff',
} as const;

/**
 * Two-stop fills for the small rounded icon tiles that mark a row's kind, as
 * [top, bottom]. Each is one hue, a touch lighter at the top. The same in
 * light and dark, because a tile carries its own white glyph.
 */
export const tileGradient = {
  blue: ['#1CA5ED', '#1488E1'],
  blueDeep: ['#4F85F6', '#3568E8'],
  cyan: ['#32C0CE', '#1D9CC6'],
  green: ['#55CA47', '#27B434'],
  orange: ['#F09F1B', '#E18A11'],
  orangeDeep: ['#F28B31', '#E26314'],
  red: ['#F45255', '#DF3955'],
  purple: ['#C46EF4', '#9F55DF'],
  gray: ['#8699AA', '#6E8397'],
} as const satisfies Record<string, readonly [string, string]>;

export type TileGradient = keyof typeof tileGradient;

/** The glyph on a `tileGradient` tile. */
export const tileGlyph = neutral[0];
