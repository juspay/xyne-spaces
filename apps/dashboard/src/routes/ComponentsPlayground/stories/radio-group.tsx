import type { ReactNode } from 'react';
import { DECISIONS, LOOKS, RADIO_GROUP_TOKENS } from '../playgrounds/RadioGroupPlayground';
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

const open = (id: string, note: string): DecisionRef => ({ id, note, state: 'open' });

const NOT_RULED = 'The plan proposes this; no ruling is recorded yet.';

export const RADIO_GROUP_STORY: ComponentStory = {
  id: 'radio-group',
  status: 'planned',
  summary:
    'Planned: radio lists, option cards, segmented rows and native radios move onto the @xyne/ui RadioGroup, in seven batches.',
  artifact: 'https://claude.ai/artifact/WLhqyLa83JpPAegpjcrtYL',
  groups: [
    group({
      id: 'list',
      category: 'Round radios',
      sites: 10,
      kind: 'undecided',
      what: 'The wrapper keeps its API and today’s ring and dot until the checked look is chosen; stock would draw a filled disc with a white dot.',
      why: `${NOT_RULED} The checked colour (V3) and the unchecked ring (C2) are open.`,
      decision: open(
        'V3',
        'Which look the checked radio takes: today’s ring and dot, the stock disc, or a darker disc.',
      ),
    }),
    group({
      id: 'native',
      category: 'Round radios',
      sites: 6,
      kind: 'look',
      what: 'Native radios, shown in browser blue today, become the package radio.',
      why: 'The text colour set on a native radio never took effect, so the move is to the shared look. No separate ruling is recorded.',
    }),
    group({
      id: 'selects',
      category: 'Round radios',
      sites: 17,
      kind: 'undecided',
      what: 'Small selects with two or three options become inline radios, cards or a segmented row.',
      why: `${NOT_RULED} D5 is approved per row, and the plan’s batch list contradicts itself on one row.`,
      decision: open(
        'D5',
        'Which small selects turn into visible radio choices, decided row by row.',
      ),
    }),
    group({
      id: 'cards',
      category: 'Cards',
      sites: 22,
      kind: 'undecided',
      what: 'Option cards become a RadioCard inside the group; the selected card gets a primary border and a light tint in this drawing.',
      why: `${NOT_RULED} The selected colour (C3) is the user’s call.`,
      decision: open('C3', 'The colour of a selected option card.'),
    }),
    group({
      id: 'segmented',
      category: 'Segmented',
      sites: 9,
      kind: 'undecided',
      what: 'The enclosed segmented toggle becomes a segmented radio group built on the ToggleGroup recipe.',
      why: `${NOT_RULED} It waits on the ToggleGroup recipe, and the checked look (C4) is open.`,
      decision: open(
        'C4',
        'The checked look of a segmented radio: a background pill or the accent fill.',
      ),
    }),
    group({
      id: 'bordered',
      category: 'Segmented',
      sites: 6,
      kind: 'undecided',
      what: 'Bordered segmented rows move to the same enclosed segmented group.',
      why: `${NOT_RULED} C4 also decides whether the RSVP buttons keep green, red and amber.`,
      decision: open('D-C', 'Whether bordered segmented rows move to the enclosed look.'),
    }),
    group({
      id: 'chips',
      category: 'Segmented',
      sites: 2,
      kind: 'undecided',
      what: 'The export chips become a small chip or segmented radio row; the analytics granularity row moves to the segmented group.',
      why: NOT_RULED,
    }),
    group({
      id: 'swatches',
      category: 'Swatches',
      sites: 2,
      kind: 'logic',
      what: 'The colour swatches stay as drawn but become real radio buttons named “Coral”, not by their hex value.',
      why: 'The plan proposes it for accessibility. No ruling is recorded.',
    }),
  ],
  decisions: DECISIONS,
  tokens: RADIO_GROUP_TOKENS,
};
