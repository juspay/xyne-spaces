/**
 * Fonts, text sizes and the icon sizes that go with them. The generator turns them into Tailwind theme values:
 * `font-medium` picks a font file, `text-body` sets size and line height.
 */

/**
 * Inter in four files, one per weight, and Geist Mono for code: the
 * dashboard's two faces. A custom font ignores a numeric weight on iOS (it
 * picks the heaviest face of the family), so `font-medium` names the Medium
 * file instead of setting a weight. Names are each file's PostScript name,
 * which is also its file name, so iOS and Android resolve the same string.
 */
export const FONTS = {
  normal: 'Inter-Regular',
  medium: 'Inter-Medium',
  semibold: 'Inter-SemiBold',
  bold: 'Inter-Bold',
  mono: 'GeistMono-Regular',
  'mono-medium': 'GeistMono-Medium',
} as const;

/**
 * Headings by level, body text by size. A step sets size, line height and
 * letter-spacing (`text-h4`); the weight is a `font-*` class next to it,
 * usually the one named on each step. Tracking tightens with size, as the
 * design does it: about -1.5% from 16px up, -1% at 14px, none below.
 */
export const TEXT_STEPS = {
  /** Big moments: empty-state and onboarding titles, large numbers. `font-bold`. */
  h1: { size: 28, lineHeight: 34, letterSpacing: -0.42 },
  /** A screen's large title, sheet and dialog titles. `font-semibold`. */
  h2: { size: 22, lineHeight: 28, letterSpacing: -0.33 },
  /** Navigation bar titles, section headers. `font-semibold`. */
  h3: { size: 17, lineHeight: 22, letterSpacing: -0.26 },
  /** The name in a list row or above a message: a chat, a person, a result. `font-medium`. */
  h4: { size: 16, lineHeight: 20, letterSpacing: -0.24 },
  /** Messages, previews, paragraphs, field text: anything read as text. `font-normal`. */
  body: { size: 16, lineHeight: 22, letterSpacing: -0.24 },
  /** Descriptions, times, helper text; with `font-medium`, buttons, tabs and chips. */
  'body-sm': { size: 14, lineHeight: 20, letterSpacing: -0.14 },
  /** Facts about an item: dates, file sizes, "edited". `font-normal`. */
  'body-xs': { size: 12, lineHeight: 16, letterSpacing: 0 },
  /** Tiny status text: counts on badges, tags. `font-semibold`. */
  'body-2xs': { size: 11, lineHeight: 13, letterSpacing: 0 },
  /** Inline code and code blocks. `font-mono`. */
  code: { size: 13, lineHeight: 18, letterSpacing: 0 },
} as const satisfies Record<string, { size: number; lineHeight: number; letterSpacing: number }>;

export type TextStep = keyof typeof TEXT_STEPS;

/**
 * The same steps as style objects, for text a class can't reach: a
 * `StyleSheet`, an animated style, a markdown input's styles.
 */
export const TEXT_STYLE = Object.fromEntries(
  Object.entries(TEXT_STEPS).map(([name, step]) => [
    name,
    { fontSize: step.size, lineHeight: step.lineHeight, letterSpacing: step.letterSpacing },
  ]),
) as Record<TextStep, { fontSize: number; lineHeight: number; letterSpacing: number }>;

/** Icons are sized with the text beside them. */
export const ICON_SIZE = {
  /** On a badge or a chip: a remove cross, a play mark. */
  xs: 12,
  /** Inline with text, and small controls. */
  sm: 16,
  /** In rows and buttons. */
  md: 20,
  /** In headers, menus and tiles. */
  lg: 24,
  /** The tab bar, and a tile's glyph. */
  xl: 28,
} as const;
