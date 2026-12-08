import type { ThemeName } from 'uniwind';

import { resolveRoles, type RoleValues } from './roles';
import { DEFAULT_THEME_ID, THEMES, THEME_IDS, isThemeId, type ThemeId } from './themes';

export type ThemeMode = 'light' | 'dark';

/**
 * The Uniwind theme each mode resolves to.
 *
 * Every theme shares Uniwind's `light` and `dark`: those are the only names it
 * wires to `prefers-color-scheme`, so the app follows the OS for free whatever
 * accent is picked. A theme differs only in its accent roles, which are
 * written over these two at runtime — see `state/apply.ts`.
 */
const VARIANT: Record<ThemeMode, ThemeName> = { light: 'light', dark: 'dark' };

export { DEFAULT_THEME_ID, THEME_IDS, THEMES, isThemeId, type ThemeId };

/** A resolved theme: what is on screen, as data */
export type Theme = {
  id: ThemeId;
  /**
   * Read this for "is the UI dark right now?" - status bar style, keyboard
   * appearance, a palette injected into a WebView.
   */
  mode: ThemeMode;
  variant: ThemeName;
  roles: RoleValues;
};

/**
 * Falls back to the default theme rather than throwing.
 *
 * A stored id outlives the build that wrote it: someone who picks a theme and
 * then installs an older build must still be able to launch — and so must one
 * whose stored id is the single palette's old name, `default`.
 */
export function resolveTheme(id: ThemeId, mode: ThemeMode): Theme {
  const themeId = isThemeId(id) ? id : DEFAULT_THEME_ID;
  return {
    id: themeId,
    mode,
    variant: VARIANT[mode],
    roles: resolveRoles(THEMES[themeId], mode),
  };
}

/** Every theme in both modes, for tests and previews. */
export function allThemes(): readonly Theme[] {
  return THEME_IDS.flatMap(id => [resolveTheme(id, 'light'), resolveTheme(id, 'dark')]);
}
