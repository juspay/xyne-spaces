import type { Look } from '../playgrounds/shell';
import { DECISIONS, LOOKS, RADIUS_LOOKS, SKELETON_TOKENS } from '../playgrounds/SkeletonPlayground';
import type { ChangeKind, ComponentStory, DecisionRef, StoryGroup } from './types';

/**
 * Skeleton story. The page already draws every look twice: the old dashboard Skeleton (a template
 * string, so its rounded-md beat most radius classes) and the package Skeleton. This file maps those
 * Look entries onto story groups and adds the reason for each.
 */

const ARTIFACT = 'https://claude.ai/artifact/WZnegS4kNYVd8yMMu1VQKF';

const D = (id: string, note: string): DecisionRef => ({ id, note, state: 'ruled' });
const D1 = D(
  'D1',
  'Accepted: each site now gets the corner radius it asks for (the old Skeleton forced 6px on most).',
);
const D5 = D(
  'D5',
  'Accepted: placeholders that drew nothing (or invisible bars) now draw muted bars.',
);
const D6 = D('D6', 'Dead or unreachable skeletons stay; removing them is not part of this PR.');
const D7 = D('D7', 'Hand-made pulse divs moved onto the package Skeleton (23 files).');
const D9 = D('D9', 'Accepted: CanvasPreview and DeskMetrics pulse the bars, not the whole card.');

interface Extra {
  category: string;
  sites: number | string;
  kind: ChangeKind;
  what: string;
  why: string;
  decision?: DecisionRef;
}

const RADIUS_WHY =
  'D1 accepted. The old Skeleton joined its classes without tailwind-merge, so its rounded-md beat rounded-full, -lg, -2xl, -[10px] and plain rounded but lost to rounded-sm and -xl. The package keeps the caller’s radius.';

const EXTRA: Record<string, Extra> = {
  avatar: {
    category: 'Corner radius',
    sites: 11,
    kind: 'look',
    what: 'Circles were 6px squares; now they are real circles.',
    why: RADIUS_WHY,
    decision: D1,
  },
  icon: {
    category: 'Corner radius',
    sites: 14,
    kind: 'look',
    what: 'Icon squares go from 6px to 8px corners.',
    why: RADIUS_WHY,
    decision: D1,
  },
  'slab-2xl': {
    category: 'Corner radius',
    sites: 16,
    kind: 'look',
    what: 'Card slabs go from 6px to 16px corners.',
    why: RADIUS_WHY,
    decision: D1,
  },
  rounded: {
    category: 'Corner radius',
    sites: 5,
    kind: 'look',
    what: 'Lines asking plain rounded go from 6px to 4px corners.',
    why: RADIUS_WHY,
    decision: D1,
  },
  ten: {
    category: 'Corner radius',
    sites: 2,
    kind: 'look',
    what: 'Key rows go from 6px to 10px corners.',
    why: RADIUS_WHY,
    decision: D1,
  },
  xl: {
    category: 'Corner radius',
    sites: 16,
    kind: 'none',
    what: 'Nothing visible: rounded-xl already rendered 12px in the old build.',
    why: 'The old rounded-xl came after rounded-md in the stylesheet, so it won. Same result now.',
    decision: D1,
  },
  rows: {
    category: 'Layouts',
    sites: 11,
    kind: 'look',
    what: 'List-row squares become circles or 8px squares; the text bars are unchanged.',
    why: RADIUS_WHY,
    decision: D1,
  },
  header: {
    category: 'Layouts',
    sites: 16,
    kind: 'look',
    what: 'The big card corner goes from 6px to 16px; the 40px icon stays 12px.',
    why: RADIUS_WHY,
    decision: D1,
  },
  slab: {
    category: 'Layouts',
    sites: '~30',
    kind: 'look',
    what: 'rounded-xl tiles are unchanged; rounded-2xl ones go from 6px to 16px.',
    why: RADIUS_WHY,
    decision: D1,
  },
  lines: {
    category: 'Layouts',
    sites: 'many',
    kind: 'none',
    what: 'Nothing visible: bars with no radius class stay at 6px.',
    why: 'The package default radius is the old one (rounded-md).',
  },
  'muted-bar': {
    category: 'Hand-made',
    sites: 3,
    kind: 'none',
    what: 'Nothing visible: a hand-made pulsing div becomes a Skeleton.',
    why: 'D7: same classes, one component.',
    decision: D7,
  },
  faint: {
    category: 'Hand-made',
    sites: 4,
    kind: 'look',
    what: 'The faint fills (bg-muted/30, /60) are gone; every placeholder uses the full muted fill.',
    why: 'D7: the faint fills were stripped when the hand-made bars moved on (17 Dec). No separate ruling for the fills is recorded.',
    decision: D7,
  },
  chip: {
    category: 'Hand-made',
    sites: 3,
    kind: 'none',
    what: 'Nothing visible: the label chip keeps its 8px corners.',
    why: 'D7: the source asked rounded-lg, and a plain div already drew it.',
    decision: D7,
  },
  image: {
    category: 'Hand-made',
    sites: 2,
    kind: 'none',
    what: 'Nothing visible: the parent clips the corners.',
    why: 'D7: rounded-none is added so the box does not round itself inside the clipping parent.',
    decision: D7,
  },
  'two-tone': {
    category: 'Fixed',
    sites: 2,
    kind: 'look',
    what: 'The CSV and attachment cards used accent bars on a muted card, which were the same colour, so nothing showed. Now they draw visible muted bars on the plain card.',
    why: 'D5 accepted.',
    decision: D5,
  },
  search: {
    category: 'Fixed',
    sites: 3,
    kind: 'look',
    what: 'Search placeholders were a still darker gradient; now they pulse in the default muted fill like every other placeholder.',
    why: 'The strong tone (D4) and the Cmd+K answer-card tone (D10) were removed on 17 Dec. D5 covers the search bars as accepted.',
    decision: D5,
  },
  wrapper: {
    category: 'Fixed',
    sites: 2,
    kind: 'look',
    what: 'The whole card used to pulse; now only the bars pulse and the card chrome stays still.',
    why: 'D9 accepted.',
    decision: D9,
  },
  invisible: {
    category: 'Fixed',
    sites: 5,
    kind: 'look',
    what: 'RolesSidebar bars had no fill and drew nothing; now they draw muted bars.',
    why: 'D5 accepted.',
    decision: D5,
  },
};

const toGroup = (look: Look): StoryGroup => {
  const e = EXTRA[look.id];
  return {
    id: look.id,
    name: look.name,
    category: e?.category ?? 'Layouts',
    sites: e?.sites ?? '?',
    where: [look.where],
    before: look.today,
    now: look.planned,
    kind: e?.kind ?? 'look',
    what: e?.what ?? look.note ?? '',
    why: e?.why ?? 'No ruling recorded.',
    ...(e?.decision ? { decision: e.decision } : {}),
    mapping: look.mapping,
  };
};

export const SKELETON_STORY: ComponentStory = {
  id: 'skeleton',
  status: 'migrated',
  summary:
    'Every placeholder uses the package Skeleton: it keeps the radius the site asks for, pulses less under reduced motion, and three broken placeholders now show.',
  artifact: ARTIFACT,
  groups: [...RADIUS_LOOKS, ...LOOKS].map(toGroup),
  behaviour: [
    {
      id: 'reduced-motion',
      title: 'No pulse under reduced motion',
      before: 'The placeholder pulsed for everyone.',
      now: 'motion-reduce:animate-none in the package Skeleton stops the pulse when the system asks for reduced motion.',
      why: 'D3, applied.',
      decision: D('D3', 'The pulse stops under reduced motion; one edit in the package Skeleton.'),
    },
    {
      id: 'import',
      title: 'Imports come from the package',
      before: 'Sites imported the dashboard Skeleton wrapper.',
      now: 'The wrapper was deleted; every importer imports @xyne/ui/components/skeleton.',
      why: 'D2, superseded on 17 Dec.',
    },
    {
      id: 'dead',
      title: 'Dead skeletons stay',
      before:
        'A few placeholders can never show (QueryBody default, LinkPreview image, Summary, DigitalTwinSettingsTab).',
      now: 'They were left in place.',
      why: 'D6: removing them is not part of this PR.',
      decision: D6,
    },
  ],
  decisions: DECISIONS,
  tokens: SKELETON_TOKENS,
};
