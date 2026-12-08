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

/**
 * The colours of the floating glass controls — the header's buttons and the
 * menus they open — from the design system's roles.
 *
 * Four reads rather than one of a list: the list form hands back a new array
 * whenever any variable changes, so every theme change would re-render the
 * caller even when these four stayed the same.
 */
export function useGlassColors(): GlassColors {
  const surface = useCSSVariable(cssVar('glass'));
  const foreground = useCSSVariable(cssVar('text-default'));
  const highlight = useCSSVariable(cssVar('state-pressed'));
  const shadow = useCSSVariable(cssVar('glass-shadow'));
  return {
    surface: String(surface),
    foreground: String(foreground),
    highlight: String(highlight),
    shadow: `0px 0.85px 4.1px 0px ${String(shadow)}`,
  };
}
