import { useCSSVariable } from 'uniwind';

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
};

const GLASS_VARIABLES = [
  cssVar('glass'),
  cssVar('text-default'),
  cssVar('state-pressed'),
  cssVar('glass-shadow'),
] as const;

/**
 * The colours of the floating glass controls — the header's buttons and the
 * menus they open — from the design system's roles.
 */
export function useGlassColors(): GlassColors {
  const [surface, foreground, highlight, shadow] = useCSSVariable([...GLASS_VARIABLES]);
  return {
    surface: String(surface),
    foreground: String(foreground),
    highlight: String(highlight),
    shadow: `0px 0.85px 4.1px 0px ${String(shadow)}`,
  };
}
