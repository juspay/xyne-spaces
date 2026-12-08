import { observe } from '@legendapp/state';
import { Appearance, Platform } from 'react-native';
import { Uniwind } from 'uniwind';

import { readStoredThemePreference } from '@/src/services/themePreferenceStorage';
import {
  DEFAULT_THEME_ID,
  THEMES,
  isThemeId,
  type Theme,
  type ThemeId,
  type ThemeMode,
} from '../tokens/palettes';
import { ACCENT_ROLES, cssVar, resolveRoles } from '../tokens/roles';
import { installNativeColours } from '../engine/native-colours';
import { theme$, type ModePreference } from './store';

/** Uniwind's adaptive names. Only these two carry its `prefers-color-scheme`
 * wiring, so only these two can be handed to it as `'system'`.
 */
const ADAPTIVE_VARIANTS = new Set<string>(['light', 'dark']);

/**
 * The one place the app writes to Uniwind.
 *
 * Everything else sets `theme$.preference` and lets the observer land it, so
 * there is exactly one ordering of `setTheme` and the native chrome.
 */
function applyTheme(theme: Theme, preferred: ModePreference): void {
  const followsSystem = preferred === 'system' && ADAPTIVE_VARIANTS.has(theme.variant);

  // `'system'` is not a theme name — it tells Uniwind to track the OS itself
  // and to clear the app's native override, so the keyboard and system alerts
  // follow along. Only its adaptive names support that.
  Uniwind.setTheme(followsSystem ? 'system' : theme.variant);

  // A non-adaptive variant leaves Uniwind setting the native scheme to
  // `unspecified`, which renders a light keyboard under a dark app. The theme's
  // own mode is the honest answer, so state it. No variant reaches this today;
  // it is here so adding one needs no change to the writer.
  if (!followsSystem && !ADAPTIVE_VARIANTS.has(theme.variant) && Platform.OS !== 'web') {
    Appearance.setColorScheme(theme.mode);
  }
}

/**
 * Which accent each mode's variables carry. The generated CSS starts both on
 * the default theme.
 */
const writtenAccent: Record<ThemeMode, ThemeId> = {
  light: DEFAULT_THEME_ID,
  dark: DEFAULT_THEME_ID,
};

/**
 * Writes a theme's accent roles over one mode, unless that mode already has them.
 *
 * Only the mode on screen is written when the accent changes: every write wakes
 * every element styled from a variable, so writing both modes would wake them
 * twice for one tap. The other mode gets the accent just before it comes on
 * screen, from the mode writer.
 *
 * The generated CSS carries the default theme; a theme differs from it only in
 * the roles that point to its accent, so those are all that is written.
 *
 * Uniwind keeps these in its variable store, which its stylesheet reload in
 * development rebuilds from CSS: after a hot reload of `global.css`, the
 * accent shows the default until the theme is next changed.
 */
function applyAccent(mode: ThemeMode, themeId: ThemeId): void {
  if (writtenAccent[mode] === themeId) return;
  const roles = resolveRoles(THEMES[themeId], mode);
  Uniwind.updateCSSVariables(
    mode,
    Object.fromEntries(ACCENT_ROLES.map(role => [cssVar(role), roles[role]])),
  );
  writtenAccent[mode] = themeId;
}

/**
 * Carries a theme chosen before this store existed.
 *
 * The legacy key is left in place: someone who installs an older build still
 * finds it.
 */
function migrateLegacyPreference(): void {
  if (theme$.preference.migrated.peek()) return;

  const legacy = readStoredThemePreference();
  if (legacy !== null) {
    theme$.preference.mode.set(legacy);
  }
  theme$.preference.migrated.set(true);
}

/**
 * A stored id this build does not know — the single palette's old name,
 * `default`, or one from a newer build — becomes the default, so the picker
 * shows a selection rather than none.
 */
function normaliseThemeId(): void {
  if (!isThemeId(theme$.preference.themeId.peek())) {
    theme$.preference.themeId.set(theme$.active.peek().id);
  }
}

let dispose: (() => void) | null = null;

/**
 * Installs the writer. Call once at module scope, before the first render.
 *
 * `observe` runs its body immediately and synchronously, and MMKV reads are
 * synchronous, so the stored theme is on screen in the first frame rather than
 * one commit later — which would paint the default theme and then swap it.
 */
export function initTheme(): void {
  if (dispose !== null) return;

  // Before the first render and the first theme write, so every component
  // mounts already handing its theme colours to the engine.
  installNativeColours();
  migrateLegacyPreference();
  normaliseThemeId();

  Appearance.addChangeListener(({ colorScheme }) => {
    theme$.systemScheme.set(colorScheme === 'dark' ? 'dark' : 'light');
  });

  // Follows the mode alone, so an accent change never re-applies it. The
  // incoming mode takes the accent before it is shown.
  const disposeMode = observe(() => {
    const mode = theme$.mode.get();
    const preferred = theme$.preference.mode.get();
    applyAccent(mode, theme$.active.id.peek());
    applyTheme(theme$.active.peek(), preferred);
  });
  const disposeAccent = observe(() => {
    applyAccent(theme$.mode.get(), theme$.active.id.get());
  });
  dispose = (): void => {
    disposeMode();
    disposeAccent();
  };
}
