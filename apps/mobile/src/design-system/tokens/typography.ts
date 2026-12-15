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
 * Headings by level, body text by size. A step sets size and line height
 * only (`text-h4`); the weight is a `font-*` class next to it, usually the
 * one named on each step.
 */
export const TEXT_STEPS = {
  /** Big moments: empty-state and onboarding titles, large numbers. `font-bold`. */
  h1: { size: 28, lineHeight: 34 },
  /** A screen's large title, sheet and dialog titles. `font-semibold`. */
  h2: { size: 22, lineHeight: 28 },
  /** Navigation bar titles, section headers. `font-semibold`. */
  h3: { size: 17, lineHeight: 22 },
  /** The name in a list row: a chat, a person, a search result. `font-medium`. */
  h4: { size: 16, lineHeight: 22 },
  /** Messages, previews, paragraphs: anything read as text. `font-normal`. */
  body: { size: 15, lineHeight: 20 },
  /** Descriptions, helper text; with `font-medium`, buttons, tabs and chips. */
  'body-sm': { size: 14, lineHeight: 19 },
  /** Facts about an item: dates, file sizes, "edited". `font-normal`. */
  'body-xs': { size: 12, lineHeight: 16 },
  /** Tiny status text: counts on badges, tags. `font-semibold`. */
  'body-2xs': { size: 11, lineHeight: 13 },
  /** Inline code and code blocks. `font-mono`. */
  code: { size: 13, lineHeight: 18 },
} as const satisfies Record<string, { size: number; lineHeight: number }>;

export type TextStep = keyof typeof TEXT_STEPS;

/**
 * The same steps as style objects, for text a class can't reach: a
 * `StyleSheet`, an animated style, a markdown input's styles.
 */
export const TEXT_STYLE = Object.fromEntries(
  Object.entries(TEXT_STEPS).map(([name, step]) => [
    name,
    { fontSize: step.size, lineHeight: step.lineHeight },
  ]),
) as Record<TextStep, { fontSize: number; lineHeight: number }>;

/** Icons are sized with the text beside them: inline with text; in rows and buttons; in tiles and the tab bar. */
export const ICON_SIZE = {
  sm: 16,
  md: 20,
  lg: 24,
} as const;
