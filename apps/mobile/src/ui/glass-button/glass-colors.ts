import { useCSSVariable, useUniwind } from 'uniwind';

import { cssVar, shadowVar } from '@/src/design-system';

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
    shadow: String(shadow),
    // White light on the edge: faint on dark glass, the top twice the bottom;
    // full on light glass, where the shadow does the outlining.
    rimTop: isDark ? 'rgba(255, 255, 255, 0.157)' : '#ffffff',
    rimBottom: isDark ? 'rgba(255, 255, 255, 0.078)' : '#ffffff',
  };
}
