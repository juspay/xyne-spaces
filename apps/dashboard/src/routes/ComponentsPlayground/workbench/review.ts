import type { PlaygroundEntry } from '../registry';
import type {
  BehaviourChange,
  ChangeKind,
  ComponentStory,
  DecisionRef,
  StoryGroup,
} from '../stories/types';

/**
 * What a reviewer should look at for one component, derived from its story: the review blocks in
 * the order they matter, the decisions it points at, and the "how it moved" flow. Nothing here
 * needs new story fields; the optional `migration` and `later` fields only sharpen the result.
 */

export type BlockId = 'looks' | 'works' | 'sizes' | 'decisions' | 'unchanged' | 'later';

export interface ReviewBlock {
  id: BlockId;
  title: string;
  /** One plain sentence on what to do with this block. */
  hint: string;
  groups: StoryGroup[];
  /** Works differently only: the story's behaviour changes. */
  behaviour?: readonly BehaviourChange[];
  /** Decisions only. */
  decisions?: { open: DecisionRef[]; ruled: DecisionRef[] };
}

const SIZE_CATEGORY = /size|spacing|radius|height|densit|padding/i;
const LATER_CATEGORY = /not migrated|later|held|out of scope/i;

const isLater = (g: StoryGroup): boolean => g.later === true || LATER_CATEGORY.test(g.category);
const isSize = (g: StoryGroup): boolean => SIZE_CATEGORY.test(g.category);

/** Every decision the story points at, once each, open first. */
export const decisionRefs = (
  story: ComponentStory,
): { open: DecisionRef[]; ruled: DecisionRef[] } => {
  const seen = new Map<string, DecisionRef>();
  const add = (d: DecisionRef | undefined): void => {
    if (!d) return;
    const prev = seen.get(d.id);
    // One open mention keeps the decision open
    if (!prev || (prev.state === 'ruled' && d.state === 'open')) seen.set(d.id, d);
  };
  story.groups.forEach(g => add(g.decision));
  story.behaviour?.forEach(b => add(b.decision));
  const all = [...seen.values()];
  return { open: all.filter(d => d.state === 'open'), ruled: all.filter(d => d.state === 'ruled') };
};

export const reviewBlocks = (story: ComponentStory): ReviewBlock[] => {
  const groups = story.groups;
  const later = groups.filter(isLater);
  const active = groups.filter(g => !isLater(g));
  const sizes = active.filter(g => isSize(g) && (g.kind === 'look' || g.kind === 'logic'));
  const rest = active.filter(g => !sizes.includes(g));
  const refs = decisionRefs(story);
  const waiting = rest.filter(g => g.kind === 'undecided');

  const blocks: ReviewBlock[] = [
    {
      id: 'looks',
      title: 'Looks different',
      hint: 'These sites changed how they look. Compare each before and now.',
      groups: rest.filter(g => g.kind === 'look'),
    },
    {
      id: 'works',
      title: 'Works differently',
      hint: 'Same look, new behaviour: keyboard, focus, analytics or timing.',
      groups: rest.filter(g => g.kind === 'logic'),
      behaviour: story.behaviour ?? [],
    },
    {
      id: 'sizes',
      title: 'Sizes and spacing',
      hint: 'Heights, corners and padding now follow the package scale.',
      groups: sizes,
    },
    {
      id: 'decisions',
      title: 'Decisions',
      hint:
        refs.open.length + waiting.length > 0
          ? 'Some looks wait on a call. Each one shows its options.'
          : 'Every decision behind this migration is ruled.',
      groups: waiting,
      decisions: refs,
    },
    {
      id: 'unchanged',
      title: 'No visible change',
      hint: 'Moved onto the package with nothing visible changed. A quick glance is enough.',
      groups: rest.filter(g => g.kind === 'none'),
    },
    {
      id: 'later',
      title: 'Left for later',
      hint: 'Not part of this migration. Shown so nothing is missed.',
      groups: later,
    },
  ];
  return blocks.filter(
    b =>
      b.groups.length > 0 ||
      (b.behaviour?.length ?? 0) > 0 ||
      (b.decisions && b.decisions.open.length + b.decisions.ruled.length > 0),
  );
};

/** The block a group sits in, for the group page's crumb. */
export const blockOf = (story: ComponentStory, groupId: string): ReviewBlock | undefined =>
  reviewBlocks(story).find(b => b.groups.some(g => g.id === groupId));

/** The order "Next" walks: blocks in review order, groups in each. */
export const reviewSequence = (story: ComponentStory): StoryGroup[] =>
  reviewBlocks(story).flatMap(b => b.groups);

export const kindCounts = (story: ComponentStory): Record<ChangeKind, number> => {
  const c: Record<ChangeKind, number> = { look: 0, logic: 0, none: 0, undecided: 0 };
  for (const g of story.groups) c[g.kind] += 1;
  return c;
};

export interface FlowStep {
  label: string;
  detail: string;
  /** The planned step of a component not migrated yet. */
  planned?: boolean;
}

/** Old component → dashboard wrapper (logic only) → @xyne/ui, plus what was removed. */
export const migrationFlow = (
  story: ComponentStory,
  entry: PlaygroundEntry,
): { steps: FlowStep[]; removed: readonly string[]; note?: string | undefined } => {
  const m = story.migration;
  const dash = entry.dashboardSource;
  const isUi = dash?.startsWith('@/components/ui') === true;
  const planned = story.status === 'planned';
  const steps: FlowStep[] = [
    {
      label: planned ? 'Today' : 'Before',
      detail:
        m?.from ??
        (dash ? (isUi ? `${dash}, with its own look` : dash) : 'Hand-built in the dashboard'),
    },
  ];
  const wrapper = m?.wrapper ?? (isUi && !planned ? dash : undefined);
  if (wrapper)
    steps.push({ label: 'Dashboard wrapper', detail: `${wrapper}, logic only`, planned });
  steps.push({ label: '@xyne/ui', detail: m?.to ?? entry.source, planned });
  return { steps, removed: m?.removed ?? [], note: m?.note };
};
