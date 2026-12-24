import type { ReactNode } from 'react';
import { DECISIONS, LABEL_TOKENS, LOOKS } from '../playgrounds/LabelPlayground';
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
const NOT_RULED = 'Proposed in the plan; no ruling is recorded yet.';
const SIZES = open(
  'D2',
  'Label sizes: 11.5px becomes 12px and checkbox text 13px becomes 14px. Open.',
);

export const LABEL_STORY: ComponentStory = {
  id: 'label',
  status: 'planned',
  summary:
    'Planned for phase 2 (not in the 21 Dec PR): raw labels and the choice rows move onto the @xyne/ui Label; the package needs no edit.',
  artifact: 'https://claude.ai/artifact/DcTFA16BoToCokiTTxttB7',
  groups: [
    group({
      id: 'field',
      category: 'Field labels',
      sites: 152,
      kind: 'undecided',
      what: 'The 14px field label becomes Label; the wrapper adds a 20px line height because stock would shrink it to 14px.',
      why: `${NOT_RULED} D1 (line height) is open.`,
      decision: open(
        'D1',
        'Line height of a field label: stock leading-none or 20px from the wrapper.',
      ),
    }),
    group({
      id: 'fieldlabel',
      category: 'Field labels',
      sites: 20,
      kind: 'undecided',
      what: 'The 11.5px, weight 600 field label becomes a 12px, weight 500 small Label; required markers become props.',
      why: `${NOT_RULED} The size is D2 and the markers D4.`,
      decision: SIZES,
    }),
    group({
      id: 'small',
      category: 'Field labels',
      sites: 59,
      kind: 'undecided',
      what: 'Small 12px and 13px labels move to the small Label, or keep their size by className.',
      why: `${NOT_RULED} D2 is open.`,
      decision: SIZES,
    }),
    group({
      id: 'regular',
      category: 'Field labels',
      sites: 13,
      kind: 'none',
      what: 'Nothing visible: regular 14px labels use Label with font-normal.',
      why: 'A className on the package Label covers it. No ruling needed or recorded.',
    }),
    group({
      id: 'desk',
      category: 'Field labels',
      sites: 26,
      kind: 'none',
      what: 'Nothing visible: the Desk label keeps its type style through className.',
      why: 'Kept on top until the Desk type scale is settled. No ruling recorded.',
    }),
    group({
      id: 'checkbox-row',
      category: 'Choice rows',
      sites: 60,
      kind: 'undecided',
      what: 'The Checkbox row text goes from 13px weight 500 to 14px weight 400.',
      why: `${NOT_RULED} D2 and D3 are open, and the Checkbox plan keeps 13px/500 instead.`,
      decision: open(
        'D3',
        'Weight of the choice-row text: 400 from the stock Label or 500 as today.',
      ),
    }),
    group({
      id: 'switch-row',
      category: 'Choice rows',
      sites: 11,
      kind: 'none',
      what: 'Nothing visible: the switch row keeps its 12px gap.',
      why: 'The gap stays until typography is decided. No ruling recorded.',
    }),
    group({
      id: 'radio-row',
      category: 'Choice rows',
      sites: 19,
      kind: 'logic',
      what: 'The row looks the same; the label and radio are tied by a generated id, not one built from the value, which collides across groups.',
      why: 'D7 proposes fixing broken associations during the move. Open, and analytics counts may shift.',
      decision: open(
        'D7',
        'Whether to fix broken label-to-control links while moving; 74 sites tie to no control.',
      ),
    }),
    group({
      id: 'caption',
      category: 'Captions',
      sites: 27,
      kind: 'undecided',
      what: 'Uppercase section captions stop being Labels and become a legend or an aria-labelledby caption.',
      why: `${NOT_RULED} D6 is open.`,
      decision: open('D6', 'Whether section captions are Labels or a separate caption style.'),
    }),
    group({
      id: 'radio-caption',
      category: 'Captions',
      sites: 3,
      kind: 'logic',
      what: 'The radio group caption points at the group with aria-labelledby, because its htmlFor targets an id nothing has today.',
      why: 'The plan proposes it as a fix. No ruling is recorded.',
    }),
    group({
      id: 'oneoffs',
      category: 'Other',
      sites: 9,
      kind: 'none',
      what: 'Nothing visible: screen-reader labels and the 16px label get Label plus className; dropzones and search boxes stay as they are.',
      why: 'Each is a one-off. No ruling recorded.',
    }),
  ],
  decisions: DECISIONS,
  tokens: LABEL_TOKENS,
};
