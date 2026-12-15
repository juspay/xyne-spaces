/**
 * The colour roles a theme defines: what a colour is for, never which feature
 * uses it. Mentions, read-more links or a ticket's status take the role that
 * means the same thing (`info-soft`, `link`, `warning`) instead of a role of
 * their own.
 */

/** Set by a theme, in light and dark. */
export const BASE_ROLES = [
  /** The page behind everything. */
  'background',
  /** A page of grouped cards, such as Settings: greyer than its cards in light, darker in dark. */
  'background-secondary',
  /** Main text and icons. */
  'foreground',
  /** Secondary text: a message preview, a description. */
  'muted',
  /** Quietest text: dates, member counts, placeholders. */
  'subtle',
  /** A block in the page: a chip, a tile, an input, a card. */
  'surface',
  /** A surface inside a surface, or a picked one. */
  'surface-secondary',
  /** Anything that floats over the page: a menu, a popover, a sheet. Lighter than the page in dark. */
  'overlay',
  /** Dims the screen behind something that holds attention. Solid: the dim fades it in. */
  'backdrop',
  /** The tint of the blurred chrome: the header's round buttons, the bottom bar and their menus. */
  'glass',
  /** See-through tint laid over any surface: a pressed or picked row. */
  'fill',
  /** Outlines of cards, fields and chips. */
  'border',
  /** Hairlines between rows. */
  'separator',
  /** Tappable text, such as "Read more". */
  'link',
  'field-background',
  'field-foreground',
  'field-placeholder',
  'field-border',
  /** The brand colour, and the text on it. */
  'accent',
  'accent-foreground',
  /** Done, online, ready. */
  'success',
  'success-foreground',
  /** Under way or needing attention; also a mention of the viewer. */
  'warning',
  'warning-foreground',
  /** Destructive, blocked or urgent. */
  'danger',
  'danger-foreground',
  /** Neutral information; also a mention of someone else. */
  'info',
  'info-foreground',
  /** A code block's keywords, strings, function names and type names. Comments are `muted`. */
  'syntax-keyword',
  'syntax-string',
  'syntax-function',
  'syntax-type',
] as const;

/** The colours with states. Each gets `-pressed`, `-soft` and `-soft-foreground`. */
export const STATE_COLORS = ['accent', 'success', 'warning', 'danger', 'info'] as const;

export type StateColor = (typeof STATE_COLORS)[number];

/** Worked out from the base roles by the generator; a theme may pin any of them. */
export const DERIVED_ROLES = [
  ...STATE_COLORS.flatMap(
    color => [`${color}-pressed`, `${color}-soft`, `${color}-soft-foreground`] as const,
  ),
  /** Keyboard and accessibility focus: the accent. */
  'focus',
] as const;

export const SEMANTIC_ROLES = [...BASE_ROLES, ...DERIVED_ROLES] as const;

export type BaseRole = (typeof BASE_ROLES)[number];
export type DerivedRole = (typeof DERIVED_ROLES)[number];
export type SemanticRole = (typeof SEMANTIC_ROLES)[number];

/** `Record`, not `Partial`: the default theme missing a base role is a compile error. */
export type BaseValues = Record<BaseRole, string>;
export type RoleValues = Record<SemanticRole, string>;

/** Namespaced so these can share Uniwind's `light` and `dark` themes with classic design without either being able to collide with the other. */
export const ROLE_PREFIX = '--color-spaces-';

export function cssVar(role: SemanticRole): string {
  return `${ROLE_PREFIX}${role}`;
}
