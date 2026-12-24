import type { ReactNode } from 'react';
import { DECISIONS, LOOKS, TOGGLE_GROUP_TOKENS } from '../playgrounds/ToggleGroupPlayground';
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

const proposed = (id: string, note: string): DecisionRef => ({ id, note, state: 'open' });
const PLAN = proposed(
  'Plan',
  'The plan adds an enclosed and a default variant plus a sliding indicator to the package ToggleGroup. Proposed, not ruled.',
);
const NOT_RULED = 'Proposed in the plan; no ruling is recorded yet.';

export const TOGGLE_GROUP_STORY: ComponentStory = {
  id: 'toggle-group',
  status: 'planned',
  summary:
    'Planned: the segmented controls, chip rows and small selects move onto the @xyne/ui ToggleGroup, which gains an enclosed and a default variant.',
  artifact: 'https://claude.ai/artifact/8zogKyLW7ASo1p8z4BrZdz',
  groups: [
    group({
      id: 'enclosed',
      category: 'Segmented controls',
      sites: 19,
      kind: 'none',
      what: 'Nothing visible: this already is the target look.',
      why: 'The plan maps it to the proposed enclosed variant. The variant is not in the package yet.',
      decision: PLAN,
    }),
    group({
      id: 'soft',
      category: 'Segmented controls',
      sites: 7,
      kind: 'none',
      what: 'Nothing visible: the soft pill moves to the proposed default variant.',
      why: 'The plan states no pixel change. The variant is not in the package yet.',
      decision: PLAN,
    }),
    group({
      id: 'line',
      category: 'Segmented controls',
      sites: 1,
      kind: 'undecided',
      what: 'The underline style has no package variant, so this row changes look.',
      why: `${NOT_RULED} D1 (no line variant) and the active colours (C3) are open.`,
      decision: proposed(
        'D1',
        'Whether the package gets a line variant, or this row changes look.',
      ),
    }),
    group({
      id: 'track',
      category: 'Segmented controls',
      sites: 8,
      kind: 'undecided',
      what: 'Hand-built tracks with their own sizes and radii become the enclosed variant at the package sizes.',
      why: NOT_RULED,
      decision: PLAN,
    }),
    group({
      id: 'joined',
      category: 'Segmented controls',
      sites: 9,
      kind: 'undecided',
      what: 'Joined bordered segments move to the enclosed look; stock outline with no gap would keep them joined.',
      why: `${NOT_RULED} D6 is open, and the active colour is a user call.`,
      decision: proposed(
        'D6',
        'Whether joined segments keep their look or move to the enclosed track.',
      ),
    }),
    group({
      id: 'chips',
      category: 'Chips',
      sites: 6,
      kind: 'undecided',
      what: 'Separate filter pills become the default soft-pill variant.',
      why: NOT_RULED,
      decision: proposed('D7', 'Whether single-choice filter chips take the default variant.'),
    }),
    group({
      id: 'multi',
      category: 'Chips',
      sites: 9,
      kind: 'undecided',
      what: 'Multiple-choice chips go through a new ToggleChips wrapper on the package group with multiple on.',
      why: `${NOT_RULED} The look of an on chip (C2) is open.`,
      decision: proposed(
        'D4',
        'A ToggleChips wrapper for several-at-once chips; the on colour (C2) is open.',
      ),
    }),
    group({
      id: 'tools',
      category: 'Content-driven',
      sites: 5,
      kind: 'none',
      what: 'Nothing visible: pen icons, swatches and thumbnails keep their own item classes.',
      why: 'The plan lets the host keep its item classes (D9). Not ruled.',
      decision: proposed('D9', 'The host keeps its own item classes for content-driven items.'),
    }),
    group({
      id: 'select',
      category: 'Selects',
      sites: 5,
      kind: 'undecided',
      what: 'Selects with two or three options become a small enclosed group with every option visible.',
      why: NOT_RULED,
    }),
  ],
  decisions: DECISIONS,
  tokens: TOGGLE_GROUP_TOKENS,
};
