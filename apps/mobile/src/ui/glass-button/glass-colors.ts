import { useCSSVariable, useUniwind } from 'uniwind';

import { black, boxShadow, cssVar, shadowVar, white } from '@/src/design-system';

/**
 * `floating` is chrome over content: the header's buttons and their menus.
 * `raised` sits on the page as a bar, like the search field and tabs: the
 * same fill, a softer wider shadow and, in light, dark hairlines, since white
 * edges and a tight shadow would vanish into a white page.
 * `bar` is the floating bottom bar over the screen's list: a deeper shadow and
 * an edge darkest along the bottom, so it stands off the rows under it.
 */
export type GlassKind = 'floating' | 'raised' | 'bar';

/**
 * The bottom bar's shadow, the reference app's tab bar's: a blur of 2.667dp
 * set 0.85dp down. Android's blur radius reads as about 1.5 times that in a
 * CSS shadow, the same conversion the glass shadow tokens use.
 */
const BAR_SHADOW = {
  light: `0px 0.85px 4px 0px ${black[12]}`,
  dark: `0px 0.85px 4px 0px ${white[2]}`,
} as const;

export type GlassColors = {
  /** The glass's own colour, laid over what shows through it. */
  surface: string;
  /** Icons and labels on the glass. */
  foreground: string;
  /** A row or press highlight on the glass. */
  highlight: string;
  /** The tight drop shadow that lifts the glass off the screen, as a `boxShadow`. */
  shadow: string;
  /** The glass's lit edge along the top, and the fainter one along the bottom (`GlassRim`). */
  rimTop: string;
  rimBottom: string;
};

const GLASS_VARIABLES = [
  cssVar('glass'),
  cssVar('foreground'),
  cssVar('fill'),
  shadowVar('glass'),
  shadowVar('glass-raised'),
] as const;

/**
 * The colours of the floating glass controls — the header's buttons and the
 * menus they open — from the design system's roles.
 */
export function useGlassColors(kind: GlassKind = 'floating'): GlassColors {
  const [surface, foreground, highlight, shadow, raisedShadow] = useCSSVariable([
    ...GLASS_VARIABLES,
  ]);
  const { theme } = useUniwind();
  const isDark = theme === 'dark';
  const raised = kind === 'raised';
  return {
    surface: String(surface),
    foreground: String(foreground),
    highlight: String(highlight),
    shadow:
      kind === 'bar'
        ? BAR_SHADOW[isDark ? 'dark' : 'light']
        : boxShadow(raised ? raisedShadow : shadow),
    ...(kind === 'bar'
      ? // Hairlines darkest at the bottom, where the bar meets the rows.
        { rimTop: isDark ? white[2.4] : black[7], rimBottom: isDark ? white[7] : black[12] }
      : raised
        ? // Hairlines: faint light ones on dark glass, dark ones on light glass.
          { rimTop: isDark ? white[2.4] : black[7], rimBottom: isDark ? white[2.7] : black[2.5] }
        : // White light on the edge: faint on dark glass, the top twice the bottom;
          // full on light glass, where the shadow does the outlining.
          { rimTop: isDark ? white[16] : white[100], rimBottom: isDark ? white[8] : white[100] }),
  };
}
