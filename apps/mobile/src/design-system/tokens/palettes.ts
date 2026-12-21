import type { ThemeName } from 'uniwind';

import { black, blue, coral, green, neutral, orange, purple, red, white } from './primitives';
import type { RoleValues } from './roles';
import type { ShadowValues } from './shape';

export type ThemeMode = 'light' | 'dark';

/** One mode of a theme: a value for every role, and its shadows. */
type ModeSpec = {
  roles: RoleValues;
  shadows: ShadowValues;
};

/** Another theme states only what differs from the default; everything else is inherited. */
type ModeChanges = {
  roles?: Partial<RoleValues>;
  shadows?: Partial<ShadowValues>;
};

type Palette = {
  /**
   * Which uniwind theme each side resolves to. Uniwind holds one flat list of theme names, so an identity and a mode together pick exactly one.
   *
   * The default identity claims `light`/`dark` deliberately: those are the only names Uniwind wires to `prefers-color-scheme`, so it follows the OS for free. A second identity needs its own names registered as `extraThemes`.
   */
  variant: Record<ThemeMode, ThemeName>;
  light: ModeSpec;
  dark: ModeSpec;
};

const DEFAULT: Palette = {
  variant: { light: 'light', dark: 'dark' },
  light: {
    roles: {
      background: neutral[0],
      'background-secondary': neutral[100],
      foreground: neutral[900],
      muted: neutral[600],
      subtle: neutral[500],
      surface: neutral[100],
      'surface-secondary': neutral[200],
      overlay: neutral[0],
      backdrop: black[100],
      glass: neutral[0],
      fill: black[6],
      border: neutral[200],
      separator: black[6],
      link: coral[600],
      accent: coral[500],
      'accent-foreground': neutral[0],
      'accent-soft': coral.tint,
      'accent-soft-foreground': coral[600],
      success: green[500],
      warning: orange[300],
      danger: red[500],
      'success-soft': green[100],
      'success-soft-foreground': green[700],
      'warning-soft': orange[100],
      'warning-soft-foreground': orange[700],
      'info-soft': blue[50],
      'info-soft-foreground': blue[550],
      /** Figma's light syntax colours. */
      'syntax-keyword': purple[700],
      'syntax-string': green[700],
      'syntax-function': blue[550],
      'syntax-type': orange[700],
      'illustration-outline': neutral[350],
      'illustration-detail': neutral[300],
      'illustration-grain': neutral[300],
      'illustration-face': neutral[0],
      'illustration-wall': neutral[50],
      'illustration-recess': neutral[100],
      /** Unused: the light page draws no halo. */
      'illustration-glow': neutral[0],
    },
    shadows: {
      surface: '0px 1px 2px 0px rgba(0, 0, 0, 0.06), 0px 1px 1px 0px rgba(0, 0, 0, 0.04)',
      overlay: '0px 10px 28px 0px rgba(0, 0, 0, 0.12), 0px 2px 6px 0px rgba(0, 0, 0, 0.08)',
      field: '0px 1px 2px 0px rgba(0, 0, 0, 0.05)',
      // Tight, a third of a point down: an edge more than a lift.
      glass: `0px 0.33px 1.5px 0px ${black[12]}`,
      // Softer and wider, so a white bar stands off a white page.
      'glass-raised': `0px 0.25px 3px 0px ${black[15]}`,
    },
  },
  dark: {
    roles: {
      background: neutral[900],
      'background-secondary': neutral[950],
      foreground: neutral[0],
      muted: neutral[400],
      subtle: neutral[500],
      surface: neutral[800],
      'surface-secondary': neutral[700],
      /**
       * Lighter than both the page and `surface`, which is the dark-theme
       * elevation model: the further from the page a thing floats, the
       * lighter it gets.
       */
      overlay: neutral[700],
      backdrop: black[100],
      /** A step above the page, so the bar, the header and the typing bar read as raised glass. */
      glass: neutral[800],
      fill: white[8],
      border: neutral[700],
      separator: white[8],
      /** Lifted to 6:1 on the dark page; the light side's coral is only 4:1 here. */
      link: coral[400],
      accent: coral[500],
      'accent-foreground': neutral[0],
      'accent-soft': coral.tint,
      'accent-soft-foreground': coral[400],
      success: green[500],
      warning: orange[300],
      danger: red[500],
      'success-soft': green[900],
      'success-soft-foreground': green[300],
      'warning-soft': orange[900],
      'warning-soft-foreground': orange[300],
      'info-soft': blue[900],
      'info-soft-foreground': blue[500],
      /** Figma has no dark syntax colours; these are the light ones' twins on the dark ramp. */
      'syntax-keyword': purple[300],
      'syntax-string': green[300],
      'syntax-function': blue[300],
      'syntax-type': orange[300],
      'illustration-outline': neutral[450],
      'illustration-detail': neutral[650],
      'illustration-grain': neutral[600],
      'illustration-face': neutral[925],
      'illustration-wall': neutral[950],
      'illustration-recess': neutral[950],
      'illustration-glow': neutral[350],
    },
    shadows: {
      // A drop shadow barely shows on a dark page; a faint light edge does the job.
      surface: '0px 0px 0px 1px rgba(255, 255, 255, 0.06)',
      overlay: '0px 0px 0px 1px rgba(255, 255, 255, 0.08), 0px 12px 32px 0px rgba(0, 0, 0, 0.55)',
      field: '0px 0px 0px 1px rgba(255, 255, 255, 0.06)',
      glass: `0px 0.33px 1.5px 0px ${white[2]}`,
      'glass-raised': `0px 0.25px 3px 0px ${white[2]}`,
    },
  },
};

/**
 * A theme built on the default: it names only what it changes. A brand
 * colour of its own would be `extendDefault({ light: 'ocean-light', dark:
 * 'ocean-dark' }, { light: { roles: { accent } }, dark: { roles: { accent } } })`,
 * with its names added to `extraThemes`.
 */
export function extendDefault(
  variant: Record<ThemeMode, ThemeName>,
  changes: Record<ThemeMode, ModeChanges>,
): Palette {
  const merge = (mode: ThemeMode): ModeSpec => ({
    roles: { ...DEFAULT[mode].roles, ...changes[mode].roles },
    shadows: { ...DEFAULT[mode].shadows, ...changes[mode].shadows },
  });
  return { variant, light: merge('light'), dark: merge('dark') };
}

const PALETTES = {
  default: DEFAULT,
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
  shadows: ShadowValues;
};

/**
 * Falls back to the default identity rather than throwing.
 *
 * A stored id outlives the build that wrote it. someone who picks a palette and then installs an older build must still be able to launch.
 */
export function resolveTheme(id: ThemeId, mode: ThemeMode): Theme {
  const palette = PALETTES[id] ?? PALETTES[DEFAULT_THEME_ID];
  const spec = palette[mode];

  return {
    id,
    mode,
    variant: palette.variant[mode],
    roles: spec.roles,
    shadows: spec.shadows,
  };
}

/** Every variant the design ships, for the generator and its tests. */
export function allThemes(): readonly Theme[] {
  return THEME_IDS.flatMap(id => [resolveTheme(id, 'light'), resolveTheme(id, 'dark')]);
}
