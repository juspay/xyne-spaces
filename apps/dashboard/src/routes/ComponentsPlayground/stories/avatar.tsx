import type { ReactNode } from 'react';
import { AVATAR_TOKENS, DECISIONS, LOOKS } from '../playgrounds/AvatarPlayground';
import type { ChangeKind, ComponentStory, DecisionRef, StoryGroup } from './types';

interface Meta {
  id: string;
  category: string;
  sites: number | string;
  kind: ChangeKind;
  what: string;
  why: string;
  decision?: DecisionRef;
}

const side = (id: string, which: 'today' | 'planned'): ReactNode =>
  LOOKS.find(l => l.id === id)?.[which] ?? null;

const group = (m: Meta): StoryGroup => {
  const look = LOOKS.find(l => l.id === m.id);
  return {
    id: m.id,
    name: look?.name ?? m.id,
    category: m.category,
    sites: m.sites,
    where: look ? [look.where] : undefined,
    mapping: look?.mapping,
    before: side(m.id, 'today'),
    now: side(m.id, 'planned'),
    kind: m.kind,
    what: m.what,
    why: m.why,
    decision: m.decision,
  };
};

const SHAPE: DecisionRef = {
  id: 'Shape',
  note: 'Round or square by default: 79 sites are round and 124 square today. Open.',
  state: 'open',
};
const SIZES: DecisionRef = {
  id: 'Sizes',
  note: 'Package gains 16, 20, 64 and 216 next to stock 24, 32 and 40; 30 merges into 32 (rule A, ruled 21 Dec).',
  state: 'ruled',
};
const NOT_RULED = 'Proposed in the plan; no ruling is recorded yet.';

export const AVATAR_STORY: ComponentStory = {
  id: 'avatar',
  status: 'planned',
  summary:
    'Planned: the dashboard Avatar family moves onto the @xyne/ui Avatar by swapping the Radix parts inside the wrapper, keeping its props and look unless ruled otherwise.',
  artifact: 'https://claude.ai/artifact/5pvAWL78SJG8N1ytovLoWF',
  groups: [
    group({
      id: 'square',
      category: 'Shapes',
      sites: 144,
      kind: 'undecided',
      what: 'The square 4px chip keeps its shape and letter palette through className, and stock adds a 1px inner ring it does not have today. Sizes 30 and 32 merge.',
      why: `${NOT_RULED} The sizes are ruled; the shape, the ring and the palette are open.`,
      decision: SHAPE,
    }),
    group({
      id: 'round',
      category: 'Shapes',
      sites: 79,
      kind: 'undecided',
      what: 'Round avatars match the stock shape; the rounded prop would drop if round became the default.',
      why: `${NOT_RULED} Round or square by default is open.`,
      decision: SHAPE,
    }),
    group({
      id: 'row',
      category: 'Contexts',
      sites: 24,
      kind: 'undecided',
      what: 'The 32px row avatar keeps its medium corner radius through className.',
      why: `${NOT_RULED} It follows the shape decision.`,
      decision: SHAPE,
    }),
    group({
      id: 'presence',
      category: 'Contexts',
      sites: 30,
      kind: 'undecided',
      what: 'The cut-out presence dot is either kept in the wrapper or replaced by the package AvatarBadge, a ringed dot on top.',
      why: `${NOT_RULED} The badge colour is flagged separately.`,
      decision: {
        id: 'Presence',
        note: 'Keep the cut-out dot, or use AvatarBadge. Open.',
        state: 'open',
      },
    }),
    group({
      id: 'stack',
      category: 'Contexts',
      sites: 21,
      kind: 'undecided',
      what: 'Stacks move to AvatarGroup with a count; square stacks and the group-DM diagonal stay in the wrapper. The stock stack is round with a 2px ring.',
      why: `${NOT_RULED} It follows the shape decision.`,
      decision: SHAPE,
    }),
    group({
      id: 'large',
      category: 'Contexts',
      sites: 7,
      kind: 'look',
      what: 'Profile avatars use the new 64 and 216 sizes.',
      why: 'The extra sizes were ruled on 21 Dec. They are not in the package yet.',
      decision: SIZES,
    }),
  ],
  decisions: DECISIONS,
  tokens: AVATAR_TOKENS,
};
