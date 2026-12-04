/**
 * The semantic roles a palette defines - meaning, not location.
 */

export const SEMANTIC_ROLES = [
  'background',
  'foreground',
  /** Secondary text: message preview, timestamp. */
  'muted',
  /** Tertiary text, quieter than `muted`: message time, member count. */
  'subtle',
  /** Hairline borders: cards, the thread hook line. */
  'outline',
  /** A mention of someone else, and the surface behind it. */
  'mention',
  'mention-surface',
  /** A mention of the viewer, and the surface behind it. */
  'mention-self',
  'mention-self-surface',
  /** The viewer's own avatar fill. */
  'identity-self',
  /** A raised block on the background: the active filter chip. */
  'surface',
  /**
   * A surface that floats *above* the screen rather than sitting on it — a
   * context menu, a popover. Distinct from `surface`, which is a block
   * within the page; this one has to read as lifted off it.
   */
  'surface-raised',
  /** Unread badge, and anything that has to read as "new". */
  'accent',
  'accent-foreground',
  /**
   * The floating glass controls: a header's round buttons and the menus they
   * open. The bottom bar's colour, so glass at the top and the bar at the
   * bottom read as one material.
   */
  'glass',
  /** The tight shadow that lifts glass off the screen. */
  'glass-shadow',
  /** A pressed or picked row, laid over whatever surface it sits on. */
  'highlight',
  /** What dims the screen behind something that has to hold attention, like an open menu. */
  'scrim',
  /**
   * A page of grouped cards, such as Settings: the page under the cards. Set
   * apart from `background` so the cards on it can read as raised in both
   * themes — darker than the cards in the dark, greyer than them in the light.
   */
  'grouped-background',
  /** The cards on a `grouped-background`. */
  'grouped-surface',
  /** The "Read more" link under a folded message: the accent, as readable text. */
  'read-more',
  /** Something finished well (an agent plan's "Done" tag), and the surface behind it. */
  'positive',
  'positive-surface',
  /**
   * Figma's Indicator/Positive, for dots and filled buttons (online, ready,
   * Join); `positive` stays the text green.
   */
  'indicator-positive',
  /**
   * Syntax colours in a message's code block: keywords, strings, function
   * names, and type names (and numbers). Comments are `muted`.
   */
  'code-keyword',
  'code-string',
  'code-function',
  'code-type',
  /** Under way (a ticket in progress), and stuck or urgent (a blocked ticket, urgent priority). */
  'warning',
  'negative',
] as const;

export type SemanticRole = (typeof SEMANTIC_ROLES)[number];

/** `Record`, not `Partial` - a palette missing a role is a compile error. */
export type RoleValues = Record<SemanticRole, string>;

/** Namespaced so these can share Uniwind's `light` and `dark` themes with classic design without either being able to collide with the other. */
export const ROLE_PREFIX = '--color-spaces-';

export function cssVar(role: SemanticRole): string {
  return `${ROLE_PREFIX}${role}`;
}
