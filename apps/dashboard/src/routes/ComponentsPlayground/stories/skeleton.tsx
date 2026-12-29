import { Skeleton } from '@xyne/ui/components/skeleton';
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

/** Placeholders at HEAD: 263 <Skeleton> elements in 92 files. The 48 corner changes (D1) were counted at the 17 Dec audit. */
const D1 = D(
  'D1',
  'Ruled 23 Dec, "accept": each site gets the corner radius it asks for (the old Skeleton forced 6px on most). 48 sites.',
);
const D5 = D(
  'D5',
  'Ruled 23 Dec, "accept, but show it properly while reviewing": placeholders that drew nothing (or invisible bars) now draw muted bars. Shots: Roles sidebar and CSV card; the text-file card is only reachable inside a call message and was not shot.',
);
const D6 = D(
  'D6',
  'Ruled 23 Dec, "recommended, removing isnt part of this pr, we are just migrating": the four dead skeletons stay.',
);
const D7 = D('D7', 'Hand-made pulse divs moved onto the package Skeleton (23 files).');
const D9 = D(
  'D9',
  'Ruled 23 Dec, "proceed with recommended": CanvasPreview and DeskMetrics pulse the bars, not the whole card (086c662644). The CanvasPreview icon tile is itself a Skeleton, so it still pulses.',
);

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
    sites: 41,
    kind: 'look',
    what: 'rounded-xl tiles (21) are unchanged; rounded-2xl ones (20) go from 6px to 16px.',
    why: RADIUS_WHY,
    decision: D1,
  },
  lines: {
    category: 'Layouts',
    sites: 124,
    kind: 'none',
    what: 'Nothing visible: the 124 bars with no radius class stay at 6px.',
    why: 'The package default radius is the old one (rounded-md).',
  },
  'muted-bar': {
    category: 'Hand-made',
    sites: 2,
    kind: 'none',
    what: 'Nothing visible: a hand-made pulsing div becomes a Skeleton.',
    why: 'D7: same classes, one component. UserActivityPanel:318–321 and the file viewer now use the package Skeleton. (ComponentTile was a third site; main deleted it in #4161, so it drops out on rebase.)',
    decision: D7,
  },
  faint: {
    category: 'Hand-made',
    sites: 3,
    kind: 'look',
    what: 'The faint fills (bg-muted/30, /60) are gone; every placeholder uses the full muted fill.',
    why: 'D7: the faint fills were stripped when the hand-made bars moved on (17 Dec), when you chose one default look everywhere (D2, D3, D4, D7, D10, D11 ruled "default").',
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
    what: 'InlineCsvFile:138 and MessageAttachment:596 used accent bars on a muted card, which were the same colour, so nothing showed. Now they draw visible muted bars on the plain card.',
    why: 'D5 accepted.',
    decision: D5,
  },
  search: {
    category: 'Fixed',
    sites: 3,
    kind: 'look',
    what: 'Search placeholders were a still darker gradient; now they pulse in the default muted fill like every other placeholder.',
    why: 'The strong tone (D4) and the Cmd+K answer-card tone (D10) were removed on 17 Dec, when the default look was chosen everywhere.',
    decision: D(
      'D4',
      'Ruled 17 Dec: search bars use the default pulsing look; the strong tone and its utility are gone (D10 does the same for the answer card).',
    ),
  },
  wrapper: {
    category: 'Fixed',
    sites: 2,
    kind: 'look',
    what: 'CanvasPreview (components/Canvas/CanvasPreview) and DeskMetricsDashboard:2896–2903: the whole card used to pulse; now only the bars pulse and the card chrome stays still.',
    why: 'D9 accepted.',
    decision: D9,
  },
  invisible: {
    category: 'Fixed',
    sites: 5,
    kind: 'look',
    what: 'RolesSidebar:59 bars had no fill and drew nothing; now they draw muted bars.',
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

/** Deliberately left as they are: dead skeletons (D6) and hand-made pulses outside this PR. */
const LATER_GROUPS: StoryGroup[] = [
  {
    id: 'dead',
    name: 'Dead or unreachable skeletons',
    category: 'Left for later',
    sites: 4,
    where: [
      'QueryBody default',
      'LinkPreview.tsx:269 (image, flag false)',
      'Summary.tsx:857',
      'DigitalTwinSettingsTab.tsx:69–70',
    ],
    before: <Skeleton className='h-9 w-48' />,
    now: <Skeleton className='h-9 w-48' />,
    kind: 'none',
    what: 'Nothing visible: they can never show, so they were left as they are and not removed. (LinkPreview:269 is still the hand-made pulse div; the others are already Skeletons.)',
    why: 'D6, ruled 23 Dec: deleting them is not part of this PR.',
    decision: D6,
    later: true,
  },
  {
    id: 'handmade-left',
    name: 'Hand-made pulse blocks still in place',
    category: 'Left for later',
    sites: 7,
    where: ['SearchResults.tsx:1804–1807', 'SearchResultsV2.tsx:48–51', 'LinkPreview.tsx:269'],
    before: <div className='h-9 w-48 animate-pulse rounded-md bg-muted' />,
    now: <div className='h-9 w-48 animate-pulse rounded-md bg-muted' />,
    kind: 'none',
    what: 'Nothing visible: these divs were never moved onto Skeleton (the search rows draw their own pulse).',
    why: 'Outside the 23 files D7 covered; they look the same as a Skeleton, so nothing is lost by leaving them.',
    later: true,
  },
];

export const SKELETON_STORY: ComponentStory = {
  id: 'skeleton',
  status: 'migrated',
  summary:
    'Every placeholder uses the package Skeleton: it keeps the radius the site asks for, pulses less under reduced motion, and three broken placeholders now show.',
  artifact: ARTIFACT,
  groups: [...[...RADIUS_LOOKS, ...LOOKS].map(toGroup), ...LATER_GROUPS],
  migration: {
    from: 'Dashboard Skeleton wrapper (components/ui/Skeleton, a template-string div with a tone prop) and hand-made animate-pulse divs',
    to: '@xyne/ui/components/skeleton',
    removed: [
      'components/ui/Skeleton.tsx (wrapper)',
      'tone prop and the search-skeleton-bar utility',
      'bg-muted/30, /60, /80, /40 faint fills and opacity-60',
    ],
    note: 'Every importer takes the package Skeleton directly (skeleton-01 to 09, last a3f08a7492; D8 in 573203d66a). One Xyne edit: motion-reduce:animate-none.',
  },
  behaviour: [
    {
      id: 'reduced-motion',
      title: 'No pulse under reduced motion',
      before: 'The placeholder pulsed for everyone.',
      now: 'motion-reduce:animate-none in the package Skeleton stops the pulse when the system asks for reduced motion.',
      why: 'D3, ruled: one edit in the package Skeleton.',
      decision: D('D3', 'The pulse stops under reduced motion; one edit in the package Skeleton.'),
    },
    {
      id: 'import',
      title: 'Imports come from the package',
      before: 'Sites imported the dashboard Skeleton wrapper.',
      now: 'The wrapper was deleted; every importer imports @xyne/ui/components/skeleton.',
      why: 'D2, ruled and superseded on 17 Dec.',
      decision: D('D2', 'The wrapper was deleted on 17 Dec; importers use the package.'),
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
