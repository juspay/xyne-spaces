import { useCSSVariable, useUniwind } from 'uniwind';

import { cssVar } from '@/src/design-system';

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
  cssVar('highlight'),
  cssVar('glass-shadow'),
] as const;

/**
 * The colours of the floating glass controls — the header's buttons and the
 * menus they open — from the design system's roles.
 */
export function useGlassColors(): GlassColors {
  const [surface, foreground, highlight, shadow] = useCSSVariable([...GLASS_VARIABLES]);
  const { theme } = useUniwind();
  const isDark = theme === 'dark';
  return {
    surface: String(surface),
    foreground: String(foreground),
    highlight: String(highlight),
    // Tight, a third of a point down: an edge more than a lift.
    shadow: `0px 0.33px 1.5px 0px ${String(shadow)}`,
    // White light on the edge: faint on dark glass, the top twice the bottom;
    // full on light glass, where the shadow does the outlining.
    rimTop: isDark ? 'rgba(255, 255, 255, 0.157)' : '#ffffff',
    rimBottom: isDark ? 'rgba(255, 255, 255, 0.078)' : '#ffffff',
  };
}
