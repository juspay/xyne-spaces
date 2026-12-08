import { useCSSVariable } from 'uniwind';

/**
 * The hairline that lifts a floating surface off the screen behind it.
 *
 * A menu (`surface-bright`) and a tray (`grouped-surface`) are both white in
 * the light mode, the page's own colour, so without an edge they dissolve
 * into it. Shared so the two read as one family.
 */
export const OVERLAY_BORDER_WIDTH = 0.3;

export function useOverlayBorderColor(): string {
  return useCSSVariable('--color-spaces-outline-low') as string;
}
