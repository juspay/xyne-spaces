import type { ReactNode } from 'react';
import { CHECKBOX_TOKENS, DECISIONS, LOOKS } from '../playgrounds/CheckboxPlayground';
import type { StoryGroup, DecisionRef, ComponentStory, ChangeKind } from './types';

const draw = (id: string, side: 'today' | 'planned'): ReactNode => {
  const look = LOOKS.find(l => l.id === id);
  return look ? look[side] : null;
};

interface Meta {
  id: string;
  category: string;
  sites: number | string;
  kind: ChangeKind;
  what: string;
  why: string;
  decision?: DecisionRef;
}

const group = (m: Meta): StoryGroup => {
  const look = LOOKS.find(l => l.id === m.id);
  return {
    id: m.id,
    name: look?.name ?? m.id,
    category: m.category,
    sites: m.sites,
    where: look ? [look.where] : undefined,
    mapping: look?.mapping,
    before: draw(m.id, 'today'),
    now: draw(m.id, 'planned'),
    kind: m.kind,
    what: m.what,
    why: m.why,
    decision: m.decision,
  };
};

const SIZE_RULED: DecisionRef = {
  id: 'D-C1',
  note: 'One box size, 16px, for every checkbox (sizing rule A, ruled 21 Dec).',
  state: 'ruled',
};
const TINT_RULED: DecisionRef = {
  id: 'F4',
  note: 'Per-area tints (blue, emerald, sky, accent) become the primary colour; settled in the 21 Dec review.',
  state: 'ruled',
};

export const CHECKBOX_STORY: ComponentStory = {
  id: 'checkbox',
  status: 'planned',
  summary:
    'Planned: the dashboard Checkbox wrapper and the native and hand-drawn boxes move onto the @xyne/ui Checkbox, one 16px size, primary fill.',
  artifact: 'https://claude.ai/artifact/GNfzdN9fYGMsSzKjdUNeaz',
  groups: [
    group({
      id: 'md',
      category: 'Sizes',
      sites: 43,
      kind: 'look',
      what: 'The box goes from 18px to 16px, the off box loses its card fill and a focus ring appears. The mixed state needs a package edit (P1) and is drawn with it.',
      why: 'Size ruled 21 Dec (D-C1). The wrapper keeps today’s 13px label text (D-C5, ruled).',
      decision: SIZE_RULED,
    }),
    group({
      id: 'sm',
      category: 'Sizes',
      sites: 17,
      kind: 'look',
      what: 'The 12px box grows to 16px; the 12px muted label text stays.',
      why: 'D-C1 collapsed the two sizes into one box size; the size prop only picks the label text.',
      decision: SIZE_RULED,
    }),
    group({
      id: 'native',
      category: 'Native boxes',
      sites: 28,
      kind: 'look',
      what: 'Native checkboxes in forms and dialogs, each with its own tint, all become the primary-coloured box.',
      why: 'F4, settled in the 21 Dec review. Four sites set a text colour on a native box that never did anything.',
      decision: TINT_RULED,
    }),
    group({
      id: 'hand',
      category: 'Hand-built boxes',
      sites: 2,
      kind: 'undecided',
      what: 'The hand-drawn row box becomes the package Checkbox and loses its card-coloured off box. Whether the hover reveal stays is not in the plan.',
      why: 'Proposed in the plan, not ruled for these two table rows. The F2 and F4 colour calls are settled, the reveal is not.',
      decision: TINT_RULED,
    }),
    group({
      id: 'grid',
      category: 'Hand-built boxes',
      sites: 1,
      kind: 'undecided',
      what: 'The blue selected-row box and the native hover box become one package Checkbox, keeping the row-number reveal.',
      why: 'Proposed in the plan; the blue-to-primary part follows F4, the reveal behaviour is not ruled.',
      decision: TINT_RULED,
    }),
    group({
      id: 'grant',
      category: 'Hand-built boxes',
      sites: 3,
      kind: 'undecided',
      what: 'The Grant / Granted text pill becomes a small Checkbox with a label; the emerald becomes primary.',
      why: 'Proposed in the plan, not ruled. The plan also disagrees with itself about which batch the :666 site is in.',
      decision: TINT_RULED,
    }),
    group({
      id: 'compare-card',
      category: 'Hand-built boxes',
      sites: 1,
      kind: 'look',
      what: 'The card stays; its 18px hand-drawn box becomes the 16px package box.',
      why: 'Follows the size ruling (D-C1). No separate ruling is recorded for this card.',
      decision: SIZE_RULED,
    }),
    group({
      id: 'perm-row',
      category: 'Hand-built boxes',
      sites: 1,
      kind: 'logic',
      what: 'The pressed-button row with a decorative box becomes a label row holding one real Checkbox.',
      why: 'The plan proposes it for correct semantics. No ruling is recorded; the look is meant to stay.',
    }),
  ],
  decisions: DECISIONS,
  tokens: CHECKBOX_TOKENS,
};
