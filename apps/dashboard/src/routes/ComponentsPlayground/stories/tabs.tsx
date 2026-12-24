import type { ReactElement } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { cn } from '@/utils/classNames';
import { TABS_TOKENS } from '../playgrounds/tabsTokens';
import type { ComponentStory, DecisionRef, Knob, StoryGroup } from './types';

/**
 * Tabs story. "Before" draws each look as the dashboard built it before the migration: the old
 * `ui/Tabs` (hand-built buttons with role=tab), SegmentedToggle's green sliding pill, and the
 * hand-built tab rows, with their exact classes. "Now" is the real @xyne/ui Tabs.
 */

// ---------------------------------------------------------------------------------------------
// Before drawings

const LABELS = ['Overview', 'Sessions', 'Tools'] as const;

/** The old `ui/Tabs` on main: 32px buttons, `bg-muted` active, `hover:bg-muted/60`. */
const OldTabs = ({ height = 'h-8' }: { height?: string }): ReactElement => (
  <div role='tablist' className='flex items-start gap-1'>
    {LABELS.map((l, i) => (
      <button
        key={l}
        type='button'
        role='tab'
        aria-selected={i === 0}
        className={cn(
          'flex shrink-0 items-center justify-center rounded-lg px-3 py-1 text-sm whitespace-nowrap transition-colors',
          height,
          i === 0
            ? 'bg-muted text-foreground'
            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

/** The hand-built raised tab on a tinted track (Citation Raw / Preview, VolumeChart and others). */
const OldEnclosed = ({
  labels = ['Overview', 'Agents'],
}: {
  labels?: readonly string[];
}): ReactElement => (
  <div className='inline-flex h-7 items-center gap-0.5 rounded-md bg-muted p-0.5'>
    {labels.map((l, i) => (
      <button
        key={l}
        type='button'
        aria-pressed={i === 0}
        className={cn(
          'h-full rounded px-2.5 text-xs font-medium',
          i === 0 ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

/** SegmentedToggle on main: green pill that slides inside a full-round bordered track. */
const OldSegmented = (): ReactElement => (
  <div className='relative inline-flex h-7 items-center rounded-full border border-border bg-muted/40 p-0.5'>
    {['Apps', 'Analytics'].map((l, i) => (
      <button
        key={l}
        type='button'
        aria-pressed={i === 0}
        className={cn(
          'relative z-10 flex h-full items-center justify-center rounded-full px-2.5 text-sm font-normal whitespace-nowrap',
          i === 0
            ? 'bg-accent text-accent-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

/** Hand-built underline row (Bookmarks): 2px coral bar under the active text. */
const OldUnderline = (): ReactElement => (
  <div className='flex w-full gap-6 border-b border-border'>
    {['Boards', 'Repos', 'Releases'].map((l, i) => (
      <button
        key={l}
        type='button'
        className={cn(
          'relative h-9 text-sm whitespace-nowrap',
          i === 0
            ? 'font-medium text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary'
            : 'text-muted-foreground',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

// ---------------------------------------------------------------------------------------------
// Now drawings

type Variant = 'default' | 'enclosed' | 'line';
type Size = 'xs' | 'sm' | 'default' | 'lg' | 'xl';
const SIZES: readonly Size[] = ['xs', 'sm', 'default', 'lg', 'xl'];
const asSize = (v: string | undefined, fallback: Size): Size =>
  SIZES.find(s => s === v) ?? fallback;

const UiTabs = ({
  variant,
  size = 'default',
  labels = LABELS,
  orientation,
  list,
  trigger,
  indicator,
}: {
  variant: Variant;
  size?: Size;
  labels?: readonly string[];
  orientation?: 'horizontal' | 'vertical';
  list?: string;
  trigger?: string;
  indicator?: string;
}): ReactElement => (
  <Tabs defaultValue={labels[0]} orientation={orientation}>
    <TabsList
      variant={variant}
      size={size}
      className={list}
      {...(indicator ? { indicatorClassName: indicator } : {})}
    >
      {labels.map(l => (
        <TabsTrigger key={l} value={l} className={trigger}>
          {l}
        </TabsTrigger>
      ))}
    </TabsList>
  </Tabs>
);

const sizeKnob = (def: Size): Knob => ({
  id: 'size',
  label: 'size',
  options: SIZES,
  default: def,
});

// ---------------------------------------------------------------------------------------------
// Decisions

const D = (id: string, note: string, state: DecisionRef['state'] = 'ruled'): DecisionRef => ({
  id,
  note,
  state,
});

const D_SOFT = D(
  'T-default',
  'The package default variant is the dashboard’s soft pill: 32px tab, 12px padding, 14px text, 8px corners. The active fill is accent, which equals muted in all three themes.',
);
const D_ENCLOSED = D(
  'T-enclosed',
  'Raised tabs on a tinted track use the package enclosed variant; most sites are 24 to 28px, so size xs or sm.',
);
const D_CLASSES = D(
  'T-classes',
  'Looks the package does not draw are a package variant plus dashboard classes; nothing is added to the package.',
);
const D_SEGMENTED = D(
  'T-segmented',
  'SegmentedToggle was restyled to the enclosed look (43bc648290). Rows that switch a whole screen are tabs; the 85 pure view-mode switches wait for ToggleGroup.',
);
const D_ONE_OFFS = D(
  'T-one-offs',
  'Open: five hand-built tab looks (emerald and green chips, a black pill, sky and rose, solid green, a dark whiteboard) have no token and need a decision each.',
  'open',
);

// ---------------------------------------------------------------------------------------------
// Groups

const GROUPS: readonly StoryGroup[] = [
  {
    id: 'soft',
    name: 'Soft pill, no track',
    category: 'Variants',
    sites: 25,
    where: [
      'AI Control Panel, Digital Twin, Library',
      'Chat channel header and thread panel',
      'ui/Tabs wrapper (9 callers)',
    ],
    mapping: "variant='default'",
    knobs: [sizeKnob('default')],
    kind: 'look',
    what: 'The active tab is still a soft pill. It is now drawn by a sliding highlight that glides between tabs instead of switching instantly, and the corners are 8px.',
    why: 'The package default variant matches the old dashboard Tabs on all 13 measured visual values in Classic. The slide is a Xyne edit of the package Tabs. The active fill is accent, equal to muted in all three themes.',
    decision: D_SOFT,
    before: <OldTabs />,
    now: k => <UiTabs variant='default' size={asSize(k['size'], 'default')} />,
  },
  {
    id: 'raised',
    name: 'Raised tab on a tinted track',
    category: 'Variants',
    sites: 11,
    where: [
      'Desk metrics, recording detail',
      'Spreadsheet sheets, CLI docs',
      'Slack migration, voice signature',
    ],
    mapping: "variant='enclosed' size='sm'",
    knobs: [sizeKnob('sm')],
    kind: 'look',
    what: 'A muted track with a white raised pill for the active tab, now with a sliding pill and 8px track corners. Sizes follow the package steps (24, 28, 32, 36, 40px).',
    why: 'This is the package enclosed variant, shadcn’s original default.',
    decision: D_ENCLOSED,
    before: <OldEnclosed />,
    now: k => (
      <UiTabs variant='enclosed' size={asSize(k['size'], 'sm')} labels={['Overview', 'Agents']} />
    ),
  },
  {
    id: 'segmented',
    name: 'Solid sliding pill (SegmentedToggle as tabs)',
    category: 'Variants',
    sites: 9,
    where: [
      'Apps marketplace, Claw organization',
      'DB visualizer (Browse / Diagram), Digital Twin memories',
      'Apps analytics (Chart / Table), calendar Month / Week / Day',
    ],
    mapping: "variant='enclosed' size='sm'",
    kind: 'look',
    what: 'The green full-round sliding pill is now the enclosed raised pill on a muted track, with rounded-rectangle corners.',
    why: 'SegmentedToggle was restyled to the enclosed look so rows that switch a whole screen read as tabs. Analytics names were rebuilt to match: SEGMENTED_TOGGLE / CHANGE_SEGMENT stay on the DB visualizer, the others become "prefix: label".',
    decision: D_SEGMENTED,
    before: <OldSegmented />,
    now: <UiTabs variant='enclosed' size='sm' labels={['Apps', 'Analytics']} />,
  },
  {
    id: 'underline',
    name: 'Underline on a full-width rule',
    category: 'Variants',
    sites: 10,
    where: [
      'Project and release detail',
      'Bookmarks (All / Reminder / Complete)',
      'Note-taker overlay, drafts, user-group form',
    ],
    mapping: "variant='line' + list 'w-full justify-start gap-6' + trigger 'flex-none px-0'",
    kind: 'look',
    what: 'The 2px coral bar under the active tab now slides between tabs. Tab text is medium weight and the list sits on a full-width rule.',
    why: 'The package line variant plus dashboard classes for the full-width rule. The underline colour was primary on 7 of the 10 sites; the others (foreground, blue, grey) now follow the package.',
    decision: D_CLASSES,
    before: <OldUnderline />,
    now: (
      <UiTabs
        variant='line'
        size='lg'
        labels={['Boards', 'Repos', 'Releases']}
        list='w-full justify-start gap-6 shadow-[inset_0_-1px_0_0_--theme(--color-border)]'
        trigger='flex-none px-0'
      />
    ),
    stage: 'wide',
  },
  {
    id: 'vertical',
    name: 'Vertical list in a side panel',
    category: 'Variants',
    sites: 2,
    where: ['Desk Insights panel', 'Data sources admin modal'],
    mapping: "variant='enclosed' orientation='vertical' + list 'w-48 items-stretch'",
    kind: 'look',
    what: 'A stacked list of tabs on a muted track with a raised active tab.',
    why: 'Package enclosed variant, vertical. The data sources modal had hardcoded xyne-gray and a hex shadow, which now follow the tokens.',
    decision: D_ENCLOSED,
    before: (
      <div className='flex w-48 flex-col gap-0.5 rounded-lg bg-muted p-0.5'>
        {['Volume', 'SLA', 'Agents'].map((l, i) => (
          <button
            key={l}
            type='button'
            className={cn(
              'h-8 rounded-md px-3 text-left text-sm',
              i === 0 ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground',
            )}
          >
            {l}
          </button>
        ))}
      </div>
    ),
    now: (
      <UiTabs
        variant='enclosed'
        orientation='vertical'
        labels={['Volume', 'SLA', 'Agents']}
        list='w-48 items-stretch'
      />
    ),
  },
  {
    id: 'filters',
    name: 'Filter rows with a tinted active fill',
    category: 'Contexts',
    sites: 2,
    where: ['Activity filters (ActivityListView)', 'DM filters (DmsPage)'],
    mapping: "variant='default' size='lg' + indicatorClassName='bg-foreground/6'",
    kind: 'look',
    what: 'Real tabs that keep their soft foreground tint for the active and hover fill, with the tint carried by host classes.',
    why: 'The tint reads on the glass panel; the muted fill did not. Activity turns the slide off (animated=false) and tints the trigger; DMs tints the sliding indicator.',
    decision: D_CLASSES,
    before: (
      <div role='tablist' className='flex gap-1'>
        {['All', 'Actionable', 'FYI'].map((l, i) => (
          <button
            key={l}
            type='button'
            role='tab'
            aria-selected={i === 0}
            className={cn(
              'h-9 rounded-lg px-3 text-sm',
              i === 0
                ? 'bg-foreground/6 text-foreground'
                : 'text-muted-foreground hover:bg-foreground/6',
            )}
          >
            {l}
          </button>
        ))}
      </div>
    ),
    now: (
      <UiTabs
        variant='default'
        size='lg'
        labels={['All', 'Actionable', 'FYI']}
        indicator='bg-foreground/6'
        trigger='flex-none hover:bg-foreground/6'
      />
    ),
  },
  {
    id: 'one-offs',
    name: 'One-offs',
    category: 'Contexts',
    sites: 5,
    where: [
      'Jira migration preview (emerald chips)',
      'Jira use-case row (black pill)',
      'WhatsApp bulk actions',
      'Excel sheet selector (solid green)',
      'Whiteboard pages (dark canvas)',
    ],
    mapping: 'no proposal yet',
    kind: 'undecided',
    what: 'Not migrated: each has a colour with no token, or sits on its own dark surface.',
    why: 'The notes say each needs a decision. Shown here as the package default for reference, not as a ruled look.',
    decision: D_ONE_OFFS,
    before: (
      <div className='flex gap-1'>
        {['Overview', 'Fields', 'Samples'].map((l, i) => (
          <button
            key={l}
            type='button'
            className={cn(
              'h-8 rounded-full px-3 text-sm',
              i === 0 ? 'bg-emerald-100 text-emerald-800' : 'text-muted-foreground',
            )}
          >
            {l}
          </button>
        ))}
      </div>
    ),
    now: <UiTabs variant='default' labels={['Overview', 'Fields', 'Samples']} />,
  },
];

export const TABS_STORY: ComponentStory = {
  id: 'tabs',
  status: 'migrated',
  summary:
    'The dashboard Tabs, SegmentedToggle and the hand-built tab rows now draw the @xyne/ui Tabs in three variants, and the active highlight slides.',
  artifact: 'https://claude.ai/artifact/82og73uovp11TLYFeXqAH2',
  groups: GROUPS,
  behaviour: [
    {
      id: 'arrow-keys',
      title: 'Arrow keys select as they move',
      before:
        'The old Tabs had its own arrow-key handler that selected the next tab and moved focus.',
      now: 'The wrapper passes activateOnFocus to the package TabsList, so arrows still select as they move; Home and End come from Base UI.',
      why: 'Keeps the old behaviour for the 9 callers of the ui/Tabs wrapper. Base UI alone would move focus without selecting.',
    },
    {
      id: 'roles',
      title: 'Roles and aria-current',
      before: 'role=tablist, role=tab, aria-selected and aria-current=page on the active tab.',
      now: 'Base UI role=tab with aria-selected; aria-current is gone. Rows that were hand-built buttons with aria-pressed (Citation Raw / Preview, composer scopes) or a radiogroup (file preview) became real tabs.',
      why: 'These are the Base UI semantics. Rows that are really segmented controls are meant to move to ToggleGroup later; the notes list the tab-role test that would break.',
    },
    {
      id: 'analytics',
      title: 'Analytics attributes',
      before: 'data-track-category and data-track-name on each tab button.',
      now: 'Same attributes on the same elements; SegmentedToggle names are rebuilt as "prefix: label" so history continues.',
      why: 'Every migrated row kept its track values exactly, as the notes record.',
    },
    {
      id: 'orientation',
      title: 'Orientation reaches Base UI',
      before: 'Arrow keys followed the data attribute only.',
      now: 'The root passes orientation to Base UI, so vertical tabs use Up and Down.',
      why: 'Fix f3b1dd2098: a data attribute alone left vertical arrow keys on Left and Right.',
    },
    {
      id: 'slide',
      title: 'Sliding highlight and panel slide',
      before: 'The active tab switched fill instantly.',
      now: 'One indicator slides to the active tab; with animatePanels the panels slide too. animated={false} restores the static fill, which the Activity filters use.',
      why: 'A Xyne edit of the package Tabs (motion), reduced-motion safe. No separate ruling recorded.',
    },
  ],
  tokens: TABS_TOKENS,
};
