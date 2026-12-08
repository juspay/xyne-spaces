/* eslint-disable @typescript-eslint/naming-convention -- token keys are the design file's names: ramp steps (`50`…`950`) and role paths (`text-low`). */
import {
  alphaBlack,
  alphaWhite,
  black,
  blue,
  green,
  grey,
  orange,
  page,
  purple,
  red,
  teal,
  white,
  yellow,
} from './primitives';
import type { AccentValues } from './themes';

/**
 * The roles: what designs use. Each names a job — the page, a plate, the main
 * words — and points to one palette step in light and one in dark.
 *
 * Named after the design file's paths, lowercased and joined: `Container/
 * Surface/High` is `container-surface-high`, the CSS variable
 * `--color-spaces-container-surface-high`, and the class
 * `bg-spaces-container-surface-high`.
 *
 * A role is a literal step, or one of the four slots of the theme's accent —
 * those are the roles a theme switch changes.
 */

type AccentSlot = 'fill' | 'onFill' | 'plate' | 'tint' | 'ink';

type RoleSource = string | { accent: AccentSlot };

type RoleDefinition = { light: RoleSource; dark: RoleSource };

const accent = (slot: AccentSlot): RoleSource => ({ accent: slot });
const both = (source: RoleSource): RoleDefinition => ({ light: source, dark: source });

const DEFINITIONS = {
  // ─── Surface · the page and what floats ────────────────────────────────────
  /** The page. */
  'surface-default': { light: page.light.default, dark: page.dark.default },
  /** What floats over the page: trays, sheets, the bottom bar. One step up in dark. */
  'surface-bright': { light: white, dark: grey.dark[200] },

  // ─── Grouped · a page of cards, such as Settings ──────────────────────────
  /**
   * The page under the cards. Set apart from `surface-default` so the cards
   * on it read as raised in both modes: greyer than them in light, darker
   * than them in dark.
   */
  'grouped-background': { light: page.light.grouped, dark: page.dark.grouped },
  /** The cards on a `grouped-background`. */
  'grouped-surface': { light: white, dark: page.dark.default },

  // ─── Glass · the floating header buttons and the menus they open ─────────
  /** The bottom bar's colour, so glass at the top and the bar read as one material. */
  glass: { light: white, dark: grey.dark[50] },
  /** The tight shadow that lifts glass off the screen. Barely there in dark, where an edge does what a shadow can't. */
  'glass-shadow': { light: alphaBlack[12], dark: alphaWhite[2] },

  // ─── Grey plates · quietest to strongest. Grey words on grey plates only ─
  'container-surface-low': { light: grey.light[100], dark: grey.dark[100] },
  'container-surface': { light: grey.light[100], dark: grey.dark[200] },
  'container-surface-high': { light: grey.light[200], dark: grey.dark[300] },
  'container-surface-highest': { light: grey.light[300], dark: grey.dark[350] },

  // ─── Text greys. The lowest sits on the page only ─────────────────────────
  /** Main words. */
  'text-default': { light: grey.light[950], dark: grey.dark[950] },
  /** A second line. */
  'text-low': { light: grey.light[800], dark: grey.dark[800] },
  /** A hint: a time, a count. */
  'text-lowest': { light: grey.light[700], dark: grey.dark[700] },

  // ─── Lines ─────────────────────────────────────────────────────────────────
  'outline-default': { light: grey.light[350], dark: grey.dark[400] },
  'outline-low': { light: alphaBlack[9], dark: alphaWhite[11] },
  'outline-lowest': { light: alphaBlack[5], dark: alphaWhite[7] },

  // ─── Laid on top ───────────────────────────────────────────────────────────
  /** Behind a tray. */
  'overlay-scrim': both(alphaBlack[20]),
  /** What dims the screen behind an open menu: solid, faded in by opacity. */
  scrim: both(black),
  'state-hover': { light: alphaBlack[4], dark: alphaWhite[5] },
  'state-pressed': { light: alphaBlack[6], dark: alphaWhite[9] },
  'state-selected': { light: grey.light[200], dark: alphaWhite[5] },

  // ─── Accent · the theme's: unread, the main action, yours ─────────────────
  /** The solid accent: a button, a badge. Takes `text-on-accent`. */
  'accent-container-fill': both(accent('fill')),
  /** A quiet accent plate that takes `accent-text`: a #channel chip. */
  'accent-container-low': both(accent('plate')),
  /** The faintest wash, behind a whole row: an unread row. */
  'accent-container-lowest': both(accent('tint')),
  /** Accent words on the page: a link. */
  'accent-text': both(accent('ink')),
  /** Words and icons on `accent-container-fill`. */
  'text-on-accent': both(accent('onFill')),

  // ─── Orange · @-you and asked of you ───────────────────────────────────────
  'container-orange': { light: orange.light[200], dark: orange.dark[400] },
  'container-orange-low': { light: orange.light[100], dark: orange.dark[200] },
  'text-orange': { light: orange.light[600], dark: orange.dark[800] },
  'indicator-orange': both(orange.dark[800]),

  // ─── Blue · messages and replies ───────────────────────────────────────────
  'container-blue': { light: blue.light[100], dark: blue.dark[300] },
  'container-blue-low': { light: blue.light[50], dark: blue.dark[100] },
  'text-blue': { light: blue.light[700], dark: blue.dark[700] },

  // ─── Positive · done, decided, online ──────────────────────────────────────
  'container-positive': { light: green.light[100], dark: green.dark[200] },
  'text-positive': { light: green.light[600], dark: green.dark[700] },
  'indicator-positive': { light: green.light[500], dark: green.dark[600] },

  // ─── Yellow · search matches and the star ──────────────────────────────────
  /** This match. */
  'container-yellow': { light: yellow.light[200], dark: yellow.dark[300] },
  /** Other matches. */
  'container-yellow-low': { light: yellow.light[100], dark: yellow.dark[200] },
  /** The star. */
  'indicator-yellow': { light: yellow.light[400], dark: yellow.dark[900] },

  // ─── Purple and teal · tags ────────────────────────────────────────────────
  'container-purple': { light: purple.light[200], dark: purple.dark[200] },
  'text-purple': { light: purple.light[800], dark: purple.dark[800] },
  'container-teal': { light: teal.light[100], dark: teal.dark[200] },
  'text-teal': { light: teal.light[800], dark: teal.dark[800] },

  // ─── Error · real problems only ────────────────────────────────────────────
  'error-container': { light: red.light[200], dark: red.dark[100] },
  'error-text': { light: red.light[700], dark: red.dark[700] },
} as const satisfies Record<string, RoleDefinition>;

export type SemanticRole = keyof typeof DEFINITIONS;

export const SEMANTIC_ROLES = Object.keys(DEFINITIONS) as readonly SemanticRole[];

/** `Record`, not `Partial` - a theme missing a role is a compile error. */
export type RoleValues = Record<SemanticRole, string>;

/** The roles a theme switch changes: those that point to the accent. */
export const ACCENT_ROLES = SEMANTIC_ROLES.filter(role => {
  const definition: RoleDefinition = DEFINITIONS[role];
  return typeof definition.light !== 'string' || typeof definition.dark !== 'string';
});

function resolveSource(
  source: RoleSource,
  accentValues: AccentValues,
  mode: 'light' | 'dark',
): string {
  if (typeof source === 'string') return source;
  const value = accentValues[source.accent];
  return typeof value === 'string' ? value : value[mode];
}

/** Every role's value for one accent in one mode. */
export function resolveRoles(accentValues: AccentValues, mode: 'light' | 'dark'): RoleValues {
  return Object.fromEntries(
    SEMANTIC_ROLES.map(role => {
      const definition: RoleDefinition = DEFINITIONS[role];
      return [role, resolveSource(definition[mode], accentValues, mode)];
    }),
  ) as RoleValues;
}

/** Namespaced so these share Uniwind's `light` and `dark` themes with the classic design without colliding with it. */
export const ROLE_PREFIX = '--color-spaces-';

export function cssVar(role: SemanticRole): string {
  return `${ROLE_PREFIX}${role}`;
}
