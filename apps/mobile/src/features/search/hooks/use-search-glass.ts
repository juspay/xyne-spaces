import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';

export type SearchGlass = {
  /** Handed to `ChromeBlur`, which lays it at 76% over frost or 85% over glass. */
  fill: string;
  shadow: string;
  rimTop: string;
  rimBottom: string;
};

/** A hairline along each edge: Telegram's 0.4 on top, a touch finer along the bottom. */
export const SEARCH_GLASS_RIM_TOP = 0.4;
export const SEARCH_GLASS_RIM_BOTTOM = 0.1;

const SEARCH_GLASS_VARIABLES = [
  cssVar('glass-raised'),
  cssVar('glass-raised-shadow'),
  cssVar('glass-edge-top'),
  cssVar('glass-edge-bottom'),
] as const;

/**
 * The field's and the tabs' glass, after Telegram's chats search pills
 * (BlurredBackgroundProviderImpl.topPanel): the raised glass roles. Light:
 * white, set off by a soft shadow and dark hairlines. Dark: a step lighter
 * than the page, with faint light hairlines and next to no shadow.
 */
export function useSearchGlass(): SearchGlass {
  const [fill, shadow, rimTop, rimBottom] = useCSSVariable([...SEARCH_GLASS_VARIABLES]);
  return {
    fill: String(fill),
    // A shade under Telegram's shadow layer (radius 2.667, 0.85 down), which
    // read a little heavy here.
    shadow: `0px 0.25px 3px 0px ${String(shadow)}`,
    rimTop: String(rimTop),
    rimBottom: String(rimBottom),
  };
}
