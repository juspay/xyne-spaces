import type { ReactNode } from 'react';
import type { Decision } from '../playgrounds/shell';
import type { TokenUse } from '../playgrounds/tokensTable';

/**
 * The review workbench's data contract. One `ComponentStory` per component lives in
 * `stories/<component>.tsx` and is listed in `stories/index.ts`. The workbench draws the tree, the
 * canvas and the addon panel from it; a story file holds data and small render helpers only.
 */

/** How the migration touched a group of sites. */
export type ChangeKind =
  /** It looks different now. */
  | 'look'
  /** It behaves differently now (analytics, keyboard, focus, timing), the look is the same. */
  | 'logic'
  /** Moved onto the package with no visible or behavioural change. */
  | 'none'
  /** The mapping waits on a decision the user has not made. */
  | 'undecided';

/** Where the component is in the migration. Sorts the tree. */
export type StoryStatus = 'migrated' | 'migrating' | 'planned';

/** A decision a group, behaviour change or option points at. */
export interface DecisionRef {
  /** The id the component's review page uses, e.g. "B4", "O6", "D-C1". */
  id: string;
  /** Plain one-line note shown on hover: what was decided (or what is open). */
  note: string;
  state: 'ruled' | 'open';
}

/** A prop the "now" render takes, shown as a segmented choice in the Try tab. */
export interface Knob {
  id: string;
  label: string;
  options: readonly string[];
  default: string;
}
export type KnobValues = Record<string, string>;

/** One group of dashboard sites that shared a look before the migration. */
export interface StoryGroup {
  /** URL slug, unique within the component. */
  id: string;
  name: string;
  /** Tree sub-heading this group sits under, e.g. "Variants", "Sizes", "Surfaces". */
  category: string;
  /** How many call sites, e.g. 41, or "~120". */
  sites: number | string;
  /** Example locations, "File.tsx:123", a few at most. */
  where?: readonly string[] | undefined;
  /** How it looked before the migration: the old component or its exact old classes. */
  before: ReactNode;
  /** How it looks now (or as planned): the @xyne/ui component as the sites use it. */
  now: ReactNode | ((knobs: KnobValues) => ReactNode);
  kind: ChangeKind;
  /** What changed, in plain words. "Nothing visible" when kind is none. */
  what: string;
  /** Why: the justification for the change or for keeping it. */
  why: string;
  decision?: DecisionRef | undefined;
  /** The mapping in code, e.g. "variant='outline' size='sm'". */
  mapping?: string | undefined;
  /** Props the now render accepts; the Try tab draws a control per knob. */
  knobs?: readonly Knob[] | undefined;
  /** "wide" gives the stage full width (dialogs, toolbars, tables); default centres the piece. */
  stage?: 'center' | 'wide' | undefined;
  /** Optional: not part of this migration (held, out of scope). Shown under "Left for later". */
  later?: boolean | undefined;
}

/** A change in behaviour rather than look. */
export interface BehaviourChange {
  id: string;
  title: string;
  before: string;
  now: string;
  why: string;
  decision?: DecisionRef | undefined;
  /** Tag on the review page: same as before, changed, or changed with nothing visible. Unset: read from `now`. */
  kind?: 'same' | 'changed' | 'hidden' | undefined;
}

export interface ComponentStory {
  /** Matches the registry entry id (registry.ts). */
  id: string;
  status: StoryStatus;
  /** One line: what the migration changed for this component, for the Overview header. */
  summary: string;
  /** The component's review page, https://claude.ai/artifact/<id>. */
  artifact?: string;
  groups: readonly StoryGroup[];
  behaviour?: readonly BehaviourChange[];
  /** Open and ruled decisions, each option drawn (the existing playground Decision shape). */
  decisions?: readonly Decision[];
  tokens?: readonly TokenUse[];
  /**
   * Optional: how the component moved, for the overview's flow strip. Each field falls back to the
   * registry (dashboardSource → source) when left out.
   */
  migration?: MigrationPath | undefined;
}

/** Old component → dashboard wrapper (logic only) → @xyne/ui, plus what the migration removed. */
export interface MigrationPath {
  /** What the dashboard used before, e.g. "Radix Tooltip in @/components/ui/Tooltip". */
  from?: string | undefined;
  /** The wrapper that stays in the dashboard, e.g. "@/components/ui/Tooltip". Omit if none. */
  wrapper?: string | undefined;
  /** The package component, e.g. "@xyne/ui/tooltip". */
  to?: string | undefined;
  /** Dependencies or files the migration removed, e.g. "@radix-ui/react-tooltip". */
  removed?: readonly string[] | undefined;
  /** One plain line under the strip, e.g. "Sites keep their imports; only the wrapper changed." */
  note?: string | undefined;
}
