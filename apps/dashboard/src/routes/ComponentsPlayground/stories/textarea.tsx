import type { ReactNode } from 'react';
import { DECISIONS, LOOKS, TEXTAREA_TOKENS } from '../playgrounds/TextareaPlayground';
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
const RULED_SIZE: DecisionRef = {
  id: 'D2',
  note: 'Textarea keeps the stock 64px minimum height and has no height sizes (sizing rule A, shared with Input, 21 Dec).',
  state: 'ruled',
};
const NOT_RULED = 'Proposed in the plan; no ruling is recorded yet.';

export const TEXTAREA_STORY: ComponentStory = {
  id: 'textarea',
  status: 'planned',
  summary:
    'Planned: the ui/Textarea and the native textareas move onto the @xyne/ui Textarea; fixed rows stay the default, with an opt-in auto-grow.',
  artifact: 'https://claude.ai/artifact/9psgedg3WyJ3C5ccGEtTEo',
  groups: [
    group({
      id: 'boxed',
      category: 'Fields',
      sites: 76,
      kind: 'look',
      what: 'The minimum height drops from 80px to 64px. Focus keeps today’s 2px ring at 10%, and invalid fields turn red.',
      why: 'Ruled 21 Dec together with Input: stock 64px, the 2px/10 focus ring with a ring border, red invalid. Radius and padding are still stock (D4).',
      decision: RULED_SIZE,
    }),
    group({
      id: 'autogrow',
      category: 'Fields',
      sites: 15,
      kind: 'undecided',
      what: 'Boxes that grow from script in onChange use an autoGrow prop capped by maxRows, so the JS height code goes.',
      why: `${NOT_RULED} The recommendation is fixed rows by default plus autoGrow; D1 is not marked ruled.`,
      decision: open(
        'D1',
        'Sizing model: fixed rows by default with an autoGrow opt-in, or stock grow-with-content.',
      ),
    }),
    group({
      id: 'mono',
      category: 'Fields',
      sites: 12,
      kind: 'undecided',
      what: 'Monospace and code boxes keep font-mono through className. With stock sizing the rows prop is ignored and the box shrinks to its text.',
      why: `${NOT_RULED} It depends on D1.`,
      decision: open(
        'D1',
        'Sizing model: decides whether rows still sets the height of code boxes.',
      ),
    }),
    group({
      id: 'ghost',
      category: 'Inline editors',
      sites: 6,
      kind: 'look',
      what: 'Borderless inline editors use a shared ghost variant with no border, no fill and no minimum height.',
      why: 'A shared ghost variant was decided on 21 Dec together with Input.',
      decision: {
        id: 'D8',
        note: 'Textarea gets a ghost variant for inline editing, shared with Input (decided 21 Dec).',
        state: 'ruled',
      },
    }),
  ],
  decisions: DECISIONS,
  tokens: TEXTAREA_TOKENS,
};
