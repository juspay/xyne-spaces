import type { ThemeName } from 'uniwind';

import { black, blue, coral, green, indigo, neutral, orange, purple, red, white } from './primitives';
import type { RoleValues } from './roles';

export type ThemeMode = 'light' | 'dark';

type Palette = {
  /**
   * Which uniwind theme each side resolves to. Uniwind holds one flat list of theme names, so an identity and a mode together pick exactly one.
   *
   * The default identity claims `light`/`dark` deliberately: those are the only names Uniwind wires to `prefers-color-scheme`, so it follows the OS for free. A second identity needs its own names registered as `extraThemes`.
   */
  variant: Record<ThemeMode, ThemeName>;
  light: RoleValues;
  dark: RoleValues;
};

const PALETTES = {
  default: {
    variant: { light: 'light', dark: 'dark' },
    light: {
      /**
       * Off-white, not white, so a floating surface can be whiter than the
       * page it floats over. Elevation in a light theme is carried by the
       * card being brighter than its background; with a white page there is
       * nowhere brighter to go and a menu can only be told apart by its
       * shadow.
       */
      background: neutral[0],
      foreground: neutral[900],
      muted: neutral[600],
      subtle: neutral[500],
      outline: neutral[200],
      mention: blue[550],
      'mention-surface': blue[50],
      'mention-self': orange[700],
      'mention-self-surface': orange[100],
      'identity-self': indigo[500],
      surface: neutral[100],
      'surface-raised': neutral[0],
      accent: coral[500],
      'accent-foreground': neutral[0],
      glass: neutral[0],
      'glass-shadow': black[12],
      highlight: black[6],
      scrim: black[100],
      'grouped-background': neutral[100],
      'grouped-surface': neutral[0],
      'read-more': coral[600],
      positive: green[700],
      'positive-surface': green[100],
      'indicator-positive': green[500],
      'code-keyword': purple[700],
      'code-string': green[700],
      'code-function': blue[550],
      'code-type': orange[700],
      warning: orange[300],
      negative: red[500],
    },
    dark: {
      background: neutral[900],
      foreground: neutral[0],
      muted: neutral[400],
      subtle: neutral[500],
      outline: neutral[700],
      mention: blue[500],
      'mention-surface': blue[900],
      'mention-self': orange[300],
      'mention-self-surface': orange[900],
      'identity-self': indigo[500],
      surface: neutral[800],
      /**
       * Lighter than both the page and `surface`, which is the dark-theme
       * elevation model: the further from the page a thing floats, the
       * lighter it gets. A chip sits in the page; a menu hovers over it.
       */
      'surface-raised': neutral[700],
      accent: coral[500],
      'accent-foreground': neutral[0],
      glass: neutral[900],
      /** Barely there: in the dark, a lighter edge does what a shadow can't. */
      'glass-shadow': white[2],
      highlight: white[8],
      scrim: black[100],
      'grouped-background': neutral[950],
      'grouped-surface': neutral[900],
      /** Lifted to 6:1 on the dark page; the light side's coral is only 4:1 here. */
      'read-more': coral[400],
      positive: green[300],
      'positive-surface': green[900],
      'indicator-positive': green[500],
      /** Figma has no dark syntax colours; these are the light ones' twins on the dark ramp. */
      'code-keyword': purple[300],
      'code-string': green[300],
      'code-function': blue[300],
      'code-type': orange[300],
      warning: orange[300],
      negative: red[500],
    },
  },
} satisfies Record<string, Palette>;

export type ThemeId = keyof typeof PALETTES;

export const DEFAULT_THEME_ID: ThemeId = 'default';

export const THEME_IDS = Object.keys(PALETTES) as readonly ThemeId[];

/** A resolved theme: what is on screen, as data */
export type Theme = {
  id: ThemeId;
  /**
   * Read this for "is the UI dark right now?" - status bar style, keyboard appearance, a palette injected into a WebView. Recognising a theme by its name breaks the moment a second identity exists.
   */
  mode: ThemeMode;
  variant: ThemeName;
  roles: RoleValues;
};

/**
 * Falls back to the default identity rather than throwing.
 *
 * A stored id outlives the build that wrote it. someone who picks a palette and then installs an older build must still be able to launch.
 */
export function resolveTheme(id: ThemeId, mode: ThemeMode): Theme {
  const palette = PALETTES[id] ?? PALETTES[DEFAULT_THEME_ID];

  return {
    id,
    mode,
    variant: palette.variant[mode],
    roles: palette[mode],
  };
}

/** Every variant the design ships, for the generator and its tests. */
export function allThemes(): readonly Theme[] {
  return THEME_IDS.flatMap(id => [resolveTheme(id, 'light'), resolveTheme(id, 'dark')]);
}
