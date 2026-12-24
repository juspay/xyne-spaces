import type { ReactElement, ReactNode } from 'react';
import { Toggle } from '@xyne/ui/components/toggle';
import { Bold } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { TOGGLE_TOKENS } from '../playgrounds/TogglePlayground';
import { GROUPS } from '../playgrounds/togglePressedColour';
import type { Group, Site } from '../playgrounds/togglePressedColour';
import type { ComponentStory, DecisionRef, KnobValues, StoryGroup } from './types';

const ARTIFACT = 'https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN';

const D_NEUTRAL: DecisionRef = {
  id: 'pressed-neutral',
  note: 'Every pressed state takes the neutral grey fill with ink text, in both variants. Ruled 21 Dec; the user kept the 8 arbitrary groups as migrated on 23 Dec.',
  state: 'ruled',
};
const D_REVAMP: DecisionRef = {
  id: 'pressed-neutral',
  note: 'Neutral pressed fill ruled 21 Dec. On 23 Dec the user said to keep the applied migration and review these 8 groups here, to decide whether the design system needs another look.',
  state: 'ruled',
};

type Variant = 'default' | 'outline';
type Size = 'xs' | 'sm' | 'default' | 'icon-xs' | 'icon-sm';
interface NowSpec {
  variant: Variant;
  size: Size;
}

/** The package variant and size each site takes now (handoff of 23 Dec, measured). */
const nowSpec = (groupId: string, site: Site): NowSpec => {
  if (groupId === 'g2') {
    if (site.label.startsWith('Compare')) return { variant: 'outline', size: 'sm' };
    if (site.label === 'Diff') return { variant: 'default', size: 'default' };
    return { variant: 'default', size: 'icon-sm' };
  }
  if (groupId === 'g5') return { variant: 'outline', size: 'default' };
  if (groupId === 'g6') return { variant: 'outline', size: 'sm' };
  if (groupId === 'g7' || groupId === 'g8') return { variant: 'default', size: 'xs' };
  if (groupId === 'g4') return { variant: 'outline', size: 'icon-sm' };
  return { variant: 'default', size: 'icon-sm' };
};

const BTN = 'inline-flex shrink-0 items-center justify-center cursor-default';

/** Group 8 was a 20px red-tint chip; the shared table draws it at 24px. */
const beforeSite = (groupId: string, site: Site): Site =>
  groupId === 'g8'
    ? { ...site, base: `${BTN} h-5 rounded px-1.5 text-xs text-muted-foreground` }
    : site;

const Mark = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='text-[10px] text-muted-foreground'>{children}</span>
);

const Pair = ({
  label,
  idle,
  on,
}: {
  label: string;
  idle: ReactNode;
  on: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <span className='text-[11px] text-foreground'>{label}</span>
    <div className='flex items-center gap-4'>
      <div className='flex flex-col items-center gap-1'>
        {idle}
        <Mark>idle</Mark>
      </div>
      <div className='flex flex-col items-center gap-1'>
        {on}
        <Mark>pressed</Mark>
      </div>
    </div>
  </div>
);

/** One representative for the 35-site toolbar group, every site for the small groups. */
const shown = (g: Group): Site[] => (g.id === 'g1' ? g.sites.slice(0, 1) : g.sites);

const Stack = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-col gap-4'>{children}</div>
);

const oldDraw = (groupId: string, g: Group): ReactElement => (
  <Stack>
    {shown(g).map(raw => {
      const s = beforeSite(groupId, raw);
      return (
        <Pair
          key={s.file}
          label={s.label}
          idle={
            <span className={cn(s.base)}>
              {s.icon}
              {s.text}
            </span>
          }
          on={
            <span className={cn(s.base, s.on)}>
              {s.icon}
              {s.text}
            </span>
          }
        />
      );
    })}
  </Stack>
);

const newDraw = (groupId: string, g: Group, override?: KnobValues): ReactElement => (
  <Stack>
    {shown(g).map(s => {
      const spec = nowSpec(groupId, s);
      const size = (override?.['size'] as Size | undefined) ?? spec.size;
      return (
        <Pair
          key={s.file}
          label={s.label}
          idle={
            <Toggle variant={spec.variant} size={size} aria-label={`${s.label} idle`}>
              {s.icon}
              {s.text}
            </Toggle>
          }
          on={
            <Toggle variant={spec.variant} size={size} pressed aria-label={`${s.label} pressed`}>
              {s.icon}
              {s.text}
            </Toggle>
          }
        />
      );
    })}
  </Stack>
);

interface GroupMeta {
  name: string;
  sites: number;
  what: string;
  why: string;
}

const META: Record<string, GroupMeta> = {
  g1: {
    name: 'G1 · Editor toolbars: coral icon on grey',
    sites: 35,
    what: 'The grey pressed fill stays; the pressed icon goes from coral to ink. Buttons now use the package icon sizes (28px, 24px in email) instead of padding. Email align buttons gained aria-pressed.',
    why: 'Neutral pressed fill ruled 21 Dec. Shown: one composer button; composer 11, compact 3, mobile 10, email 11.',
  },
  g2: {
    name: 'G2 · Solid coral fill',
    sites: 4,
    what: 'Pressed was solid coral with white text; now the grey fill. Canvas Diff also loses its grey fill at rest. Compare is now an outline toggle at 28px (was 26px) and has aria-pressed.',
    why: 'Neutral pressed fill ruled 21 Dec; the strong coral state was one of the arbitrary looks the user asked to review on 23 Dec.',
  },
  g3: {
    name: 'G3 · Coral icon, no fill',
    sites: 2,
    what: 'Streams pin and focus: pressed was only a coral icon. It is now the grey fill with an ink icon, in a 28px button (was 26px).',
    why: 'Neutral pressed fill ruled 21 Dec. The old look was "text colour only"; the plan had asked for a special tone, which was not added.',
  },
  g4: {
    name: 'G4 · Coral tint with coral border',
    sites: 1,
    what: 'App Publish: pressed was a coral tint with a coral border. Now an outline toggle: grey fill, the border stays neutral. Same 28px size.',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
  g5: {
    name: 'G5 · Blue tint with blue border',
    sites: 1,
    what: 'Dashboard Chat: pressed was a 10% blue tint with a blue border and dark text. Now an outline toggle with the grey fill. The sparkles icon keeps its blue.',
    why: 'Neutral pressed fill ruled 21 Dec. The old ink did not flip in Midnight (dark on dark).',
  },
  g6: {
    name: 'G6 · Action-colour outline',
    sites: 1,
    what: 'Error-report mic: pressed was an action-colour border and text (green in Classic, blue in Midnight). Now grey fill; aria-pressed is new. 28px tall (was 26px).',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
  g7: {
    name: 'G7 · Indigo tint',
    sites: 1,
    what: 'Ticket exact-search "ab" chip: pressed was an indigo tint with indigo text. Now the grey fill, in the 24px xs size (was 18px).',
    why: 'Neutral pressed fill ruled 21 Dec; xs size from the T3 scale (the package Button sizes).',
  },
  g8: {
    name: 'G8 · Red tint',
    sites: 1,
    what: 'Voice "problems only": pressed was a red tint with red text. Now the grey fill, in the 24px xs size (was 20px). aria-pressed is new.',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
};

const pressedGroups: readonly StoryGroup[] = GROUPS.map(g => {
  const m = META[g.id];
  if (!m) throw new Error(`No story text for ${g.id}`);
  const knobs =
    g.id === 'g1'
      ? ([
          { id: 'size', label: 'Size', options: ['icon-sm', 'icon-xs', 'sm'], default: 'icon-sm' },
        ] as const)
      : undefined;
  return {
    id: g.id,
    name: m.name,
    category: 'Pressed colour',
    sites: m.sites,
    where: Array.from(new Set(g.sites.map(s => s.file))).slice(0, 4),
    before: oldDraw(g.id, g),
    now: knobs ? (k: KnobValues): ReactElement => newDraw(g.id, g, k) : newDraw(g.id, g),
    ...(knobs ? { knobs } : {}),
    kind: 'look' as const,
    what: m.what,
    why: m.why,
    decision: g.id === 'g1' ? D_NEUTRAL : D_REVAMP,
    mapping:
      g.id === 'g1'
        ? "variant='default' size='icon-sm'"
        : `variant='${nowSpec(g.id, g.sites[0]!).variant}' size='${nowSpec(g.id, g.sites[0]!).size}'`,
  };
});

const reaction = (pressed: boolean, quick: boolean): ReactElement => (
  <Toggle
    variant='reaction'
    pressed={pressed}
    size={quick ? 'icon-sm' : 'xs'}
    aria-label={quick ? 'Quick reaction' : 'Reaction chip'}
  >
    <span aria-hidden>👍</span>
    {!quick && <span>3</span>}
  </Toggle>
);

const otherGroups: readonly StoryGroup[] = [
  {
    id: 'neutral-fill',
    name: 'Already neutral (Wrap, Pages, Comments)',
    category: 'Unchanged looks',
    sites: 9,
    where: ['FilePreview Wrap / Pages', 'SDLC folder Comments'],
    before: (
      <Pair
        label='Wrap'
        idle={
          <span className={cn(BTN, 'h-7 gap-1 rounded-md px-2.5 text-sm text-muted-foreground')}>
            Wrap
          </span>
        }
        on={
          <span className={cn(BTN, 'h-7 gap-1 rounded-md bg-muted px-2.5 text-sm text-foreground')}>
            Wrap
          </span>
        }
      />
    ),
    now: (
      <Pair
        label='Wrap'
        idle={
          <Toggle size='sm' aria-label='Wrap idle'>
            Wrap
          </Toggle>
        }
        on={
          <Toggle size='sm' pressed aria-label='Wrap pressed'>
            Wrap
          </Toggle>
        }
      />
    ),
    kind: 'none',
    mapping: "size='sm'",
    what: 'Nothing visible: pressed was already the grey fill with ink, which is the package look.',
    why: 'These sites were the closest to stock before the migration (plan measurements).',
  },
  {
    id: 'reaction',
    name: 'Reactions: the one coloured pressed look',
    category: 'Variants',
    sites: 2,
    where: ['Message reaction chip', 'InlineQuickReactions:49'],
    before: (
      <Stack>
        <Pair
          label='Reaction chip'
          idle={
            <span className={cn(BTN, 'h-6 gap-1 rounded-full bg-muted px-2 text-xs')}>👍 3</span>
          }
          on={
            <span
              className={cn(
                BTN,
                'h-6 gap-1 rounded-full border border-action-primary bg-accent px-2 text-xs',
              )}
            >
              👍 3
            </span>
          }
        />
      </Stack>
    ),
    now: <Pair label='Reaction chip' idle={reaction(false, false)} on={reaction(true, false)} />,
    kind: 'none',
    mapping: "variant='reaction' size='xs' | 'icon-sm'",
    what: 'Reacted keeps an accent fill with an action-colour border (green in Classic, blue in Midnight). The reaction variant lives only in the Toggle, so ToggleGroup never gets it.',
    why: 'Ruled 22 Dec: reactions keep their original tokens, the one exception to the neutral pressed fill. The old drawing here is approximate; no before capture is recorded.',
    decision: {
      id: 'reaction',
      note: 'Reactions are the one exception to the neutral pressed fill (22 Dec).',
      state: 'ruled',
    },
  },
  {
    id: 'sizes',
    name: 'Size scale',
    category: 'Sizes',
    sites: 'all',
    before: (
      <Pair
        label='Hand-sized by padding (p-1.5, 26 to 30px)'
        idle={
          <span className={cn(BTN, 'size-[26px] rounded-md text-muted-foreground')}>
            <Bold className='size-4' />
          </span>
        }
        on={
          <span className={cn(BTN, 'size-[26px] rounded-md bg-muted text-foreground')}>
            <Bold className='size-4' />
          </span>
        }
      />
    ),
    now: ({ size }): ReactElement => (
      <Pair
        label={`size='${size ?? 'icon-sm'}'`}
        idle={
          <Toggle size={(size ?? 'icon-sm') as Size} aria-label='idle'>
            <Bold />
          </Toggle>
        }
        on={
          <Toggle size={(size ?? 'icon-sm') as Size} pressed aria-label='pressed'>
            <Bold />
          </Toggle>
        }
      />
    ),
    knobs: [
      {
        id: 'size',
        label: 'Size',
        options: ['icon-xs', 'icon-sm', 'default', 'xs', 'sm'],
        default: 'icon-sm',
      },
    ],
    kind: 'look',
    what: 'Buttons took their size from padding; they now use the package Button size set: xs 24, sm 28, default 32, lg 36, xl 40, and squares icon-xs to icon-xl.',
    why: 'Ruled 21 Dec (T3): one shared scale with the package Button. Idle text is muted, hover fill and ink, stock ring and 150ms motion (T5).',
    decision: { id: 'T3', note: 'The Toggle uses the package Button size set.', state: 'ruled' },
  },
];

export const TOGGLE_STORY: ComponentStory = {
  id: 'toggle',
  status: 'migrated',
  summary:
    'One neutral pressed look for every toggle: 46 sites that pressed in coral, blue, red or indigo now press to the grey fill, on the package Button size scale.',
  artifact: ARTIFACT,
  groups: [...pressedGroups, ...otherGroups],
  behaviour: [
    {
      id: 'aria-pressed',
      title: 'aria-pressed added',
      before:
        'Compare, the email align buttons, the error-report mic and "problems only" had no aria-pressed.',
      now: 'All of them report their pressed state.',
      why: 'One dashboard ui/Toggle with pressed and onPressedChange (T9, ruled 21 Dec).',
      decision: { id: 'T9', note: 'One ui/Toggle, logic only.', state: 'ruled' },
    },
    {
      id: 'panel-openers',
      title: 'Panel openers keep aria-pressed',
      before:
        'The plan counted 16 buttons that open a side panel; the proposal was to give them aria-expanded.',
      now: 'They migrate as Toggles and keep aria-pressed.',
      why: 'Changed on the user’s go, 21 Dec (T1).',
      decision: { id: 'T1', note: 'Panel openers become Toggles.', state: 'ruled' },
    },
    {
      id: 'insert-image',
      title: 'Insert image is a Button',
      before: 'A toggle-styled button.',
      now: 'A ghost Button with aria-expanded; its open state replaces pressed.',
      why: 'Ruled as Q7 on the plan: it opens a popup, so it is not a toggle.',
      decision: { id: 'Q7', note: 'Insert image stays a Button.', state: 'ruled' },
    },
    {
      id: 'resolve',
      title: 'Comment Resolve stays a Toggle',
      before: 'Pressed meant resolved, with one label.',
      now: 'Unchanged.',
      why: 'Ruled T8.',
      decision: { id: 'T8', note: 'Resolve stays a Toggle with one label.', state: 'ruled' },
    },
  ],
  decisions: [
    {
      title: 'Pressed colour',
      detail:
        'Ruled neutral. The 8 coloured groups are shown above so a later variant can be weighed.',
      activeColor: true,
      options: [
        {
          label: 'Neutral grey fill (applied)',
          preview: (
            <Toggle pressed aria-label='neutral'>
              <Bold />
            </Toggle>
          ),
        },
        {
          label: 'A coral-pressed or tint variant',
          note: 'Not built. No decision recorded; open for the design system.',
        },
      ],
    },
  ],
  tokens: TOGGLE_TOKENS,
};
