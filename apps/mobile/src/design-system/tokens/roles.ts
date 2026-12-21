/**
 * The colour roles a theme defines: what a colour is for, never which feature
 * uses it. Mentions, read-more links or a ticket's status take the role that
 * means the same thing (`info-soft`, `link`, `warning`) instead of a role of
 * their own.
 */

/**
 * Every role a theme sets, in light and dark: only the ones a screen uses. A
 * screen that needs a new one adds it here and gives it a value in each mode.
 */
export const SEMANTIC_ROLES = [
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
  /** The brand colour, and the text on it. */
  'accent',
  'accent-foreground',
  /** A quiet tint of the accent for something chosen, like a tab's pill, and the text on it. */
  'accent-soft',
  'accent-soft-foreground',
  /** Done, online, ready. */
  'success',
  /** Under way or needing attention. */
  'warning',
  /** Destructive, blocked or urgent. */
  'danger',
  /** A quiet tint of a status, for a chip or a badge, and the text on it. */
  'success-soft',
  'success-soft-foreground',
  /** Also a mention of the viewer. */
  'warning-soft',
  'warning-soft-foreground',
  /** Neutral information; also a mention of someone else. */
  'info-soft',
  'info-soft-foreground',
  /** A code block's keywords, strings, function names and type names. Comments are `muted`. */
  'syntax-keyword',
  'syntax-string',
  'syntax-function',
  'syntax-type',
  /**
   * An empty state's drawing: an object pressed out of the page. Its outline,
   * the quieter lines inside it, the dots that shade its walls, its top face,
   * the walls themselves, the floor of an opening, and the halo around it.
   */
  'illustration-outline',
  'illustration-detail',
  'illustration-grain',
  'illustration-face',
  'illustration-wall',
  'illustration-recess',
  'illustration-glow',
] as const;

export type SemanticRole = (typeof SEMANTIC_ROLES)[number];

/** `Record`, not `Partial`: a theme missing a role is a compile error. */
export type RoleValues = Record<SemanticRole, string>;

/** Namespaced so these can share Uniwind's `light` and `dark` themes with classic design without either being able to collide with the other. */
export const ROLE_PREFIX = '--color-spaces-';

export function cssVar(role: SemanticRole): string {
  return `${ROLE_PREFIX}${role}`;
}
