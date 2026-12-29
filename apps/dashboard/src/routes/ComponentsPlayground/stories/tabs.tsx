import { useState, type ReactElement } from 'react';
import { GitBranch, Grid01, RocketShip } from '@xyne/icons';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { ClickhouseIcon, PostgresIcon, XyneSpacesIcon } from '@/assets/icons';
import { cn } from '@/utils/classNames';
import { TABS_TOKENS } from '../playgrounds/tabsTokens';
import type { ComponentStory, DecisionRef, Knob, StoryGroup } from './types';

/**
 * Tabs story, current to HEAD a99419e534 (Tabs work through d7e8a60aec). Site counts are after the
 * rebase onto origin/main fb354997be, which removed the Dynamic Dashboard (#4161) and the Slack,
 * Jira and WhatsApp migration screens. "Before" draws each look
 * as main builds it: the old `ui/Tabs` (hand-built buttons with role=tab), SegmentedToggle's green
 * sliding pill, the hand-built rows and the Radix project page, with their exact classes. "Now" is
 * the real @xyne/ui Tabs with the props and classes the sites pass at HEAD.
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

/** Hand-built underline row (Bookmarks on main): 2px coral bar under the active text. */
const OldUnderline = (): ReactElement => (
  <div className='flex w-full gap-6 border-b border-border'>
    {['All', 'Reminder', 'Complete'].map((l, i) => (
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

/** DataSourcesAdminModal's source list (dataSources.constants.tsx on this branch; main removed both). */
const SOURCE_TYPES = [
  { id: 'postgres', label: 'Postgres', icon: <PostgresIcon />, disabled: false },
  { id: 'clickhouse', label: 'Clickhouse', icon: <ClickhouseIcon />, disabled: false },
  { id: 'xyne', label: 'Xyne Spaces', icon: <XyneSpacesIcon />, disabled: true },
] as const;

const PROJECT_TABS = [
  { value: 'boards', label: 'Boards', Icon: Grid01 },
  { value: 'repos', label: 'Repos', Icon: GitBranch },
  { value: 'release', label: 'Release', Icon: RocketShip },
] as const;
type ProjectTab = (typeof PROJECT_TABS)[number]['value'];
const PROJECT_HEADING: Record<ProjectTab, string> = {
  boards: 'Boards',
  repos: 'Repositories',
  release: 'Release',
};

/**
 * ProjectDetailScreen on main: the bar is one Radix root (exact TabTrigger classes) and the panels
 * a second Radix root, so each panel's aria-labelledby names a trigger id that is not in the page.
 */
const OldProjectPage = (): ReactElement => (
  <div className='w-full'>
    <div className='rounded-t-lg border-b border-border bg-background'>
      <div role='tablist' aria-orientation='horizontal' className='flex gap-0 px-6'>
        {PROJECT_TABS.map(({ value, label, Icon }, i) => (
          <button
            key={value}
            type='button'
            role='tab'
            aria-selected={i === 0}
            className={cn(
              'flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 -mb-px',
              'text-muted-foreground border-transparent hover:text-foreground hover:border-muted',
              i === 0 && 'text-primary border-primary',
              'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            )}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>
    </div>
    <div className='rounded-b-lg border border-t-0 border-border bg-background p-6 shadow-xs'>
      <h2 className='mb-6 text-2xl font-bold text-foreground'>Boards</h2>
      <div
        role='tabpanel'
        aria-labelledby='radix-:r1:-trigger-boards'
        className='outline-hidden text-sm text-muted-foreground'
      >
        Boards panel. Its aria-labelledby points at a trigger id from the other root.
      </div>
    </div>
  </div>
);

/** DataSourcesAdminModal's source list on main: hand-built buttons, xyne-gray, title on the disabled one. */
const OldDataSources = (): ReactElement => (
  <div className='w-[220px] shrink-0 space-y-1 overflow-auto border-r border-xyne-gray-200 bg-xyne-gray-50 p-3'>
    {SOURCE_TYPES.map((st, i) => {
      const active = i === 0;
      return (
        <button
          key={st.id}
          type='button'
          disabled={st.disabled}
          title={st.disabled ? 'Coming soon' : undefined}
          aria-pressed={active}
          className={`w-full flex items-center gap-2.5 px-3 h-10 rounded-lg text-[14px] leading-[20px] transition-colors ${
            active
              ? 'bg-white border border-xyne-gray-200 shadow-[0px_1px_2px_0px_rgba(0,0,0,0.06)] text-xyne-gray-900 font-semibold'
              : st.disabled
                ? 'text-xyne-gray-400 cursor-default font-medium'
                : 'text-xyne-gray-600 hover:bg-white/60 border border-transparent font-medium'
          }`}
        >
          <span className='flex h-4 w-4 shrink-0 items-center justify-center'>{st.icon}</span>
          {st.label}
        </button>
      );
    })}
  </div>
);

/** Preferences' section list on main: hand-built role=tab rows, accent fill on the active one. */
const OldVertical = (): ReactElement => (
  <div role='tablist' className='flex w-52 flex-col gap-0.5 p-2'>
    {['Appearance', 'Notifications', 'Shortcuts'].map((l, i) => (
      <button
        key={l}
        type='button'
        role='tab'
        aria-selected={i === 0}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm transition-colors',
          i === 0
            ? 'bg-accent font-medium text-accent-foreground'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

/** The whiteboard page switcher, hand-built on main and at HEAD (CallWhiteboard.tsx:793). */
const Whiteboard = (): ReactElement => (
  <div
    className='flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-gray-700/70 bg-gray-900/95 p-1 shadow-xl'
    aria-label='Whiteboard pages'
  >
    {['1', '2', '3'].map((l, i) => (
      <button
        key={l}
        type='button'
        aria-pressed={i === 0}
        className={cn(
          'flex h-8 min-w-8 items-center justify-center rounded-full px-3 text-xs font-semibold transition-colors',
          i === 0 ? 'bg-white text-gray-950' : 'text-gray-300 hover:bg-gray-700 hover:text-white',
        )}
      >
        {l}
      </button>
    ))}
  </div>
);

/** The one-offs left after the rebase on main, with their exact classes. */
const OldOneOffs = (): ReactElement => (
  <div className='flex flex-col items-start gap-4'>
    {/* Excel sheet selector: solid action-primary */}
    <div className='mb-2 flex space-x-2 overflow-x-auto'>
      {['Sheet1', 'Sheet2'].map((l, i) => (
        <button
          key={l}
          type='button'
          className={cn(
            'shrink-0 rounded border px-3 py-1 text-sm whitespace-nowrap',
            i === 0
              ? 'bg-action-primary text-action-primary-foreground'
              : 'bg-background text-foreground',
          )}
        >
          {l}
        </button>
      ))}
    </div>
    <Whiteboard />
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
  animated,
  animatePanels,
  list,
  trigger,
  indicator,
}: {
  variant: Variant;
  size?: Size;
  labels?: readonly string[];
  orientation?: 'horizontal' | 'vertical';
  animated?: boolean;
  animatePanels?: boolean;
  list?: string;
  trigger?: string;
  indicator?: string;
}): ReactElement => (
  <Tabs
    defaultValue={labels[0]}
    orientation={orientation}
    {...(animated === undefined ? {} : { animated })}
    {...(animatePanels === undefined ? {} : { animatePanels })}
  >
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

/** The underline rows at HEAD: a wrapper draws the 1px rule, the list is line lg, tabs are flex-none. */
const NowUnderline = (): ReactElement => (
  <div className='w-full px-6 shadow-[inset_0_-1px_0_0_--theme(--color-border)]'>
    <UiTabs variant='line' size='lg' labels={['All', 'Reminder', 'Complete']} trigger='flex-none' />
  </div>
);

/** ProjectDetailScreen at HEAD (ProjectDetailScreen.tsx:486): one root holds the bar and the panels. */
const NowProjectPage = (): ReactElement => {
  const [tab, setTab] = useState<ProjectTab>('boards');
  return (
    <Tabs value={tab} onValueChange={v => setTab(v as ProjectTab)} animatePanels={false}>
      <div className='rounded-t-lg bg-background px-6 shadow-[inset_0_-1px_0_0_--theme(--color-border)]'>
        <TabsList variant='line' size='lg' aria-label='Project sections'>
          {PROJECT_TABS.map(({ value, label, Icon }) => (
            <TabsTrigger key={value} value={value} className='flex-none'>
              <Icon data-icon='inline-start' />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className='rounded-b-lg border border-t-0 border-border bg-background p-6 shadow-xs'>
        <h2 className='mb-6 text-2xl font-bold text-foreground'>{PROJECT_HEADING[tab]}</h2>
        {PROJECT_TABS.map(({ value, label }) => (
          <TabsContent key={value} value={value} className='text-[length:inherit] outline-hidden'>
            <span className='text-sm text-muted-foreground'>
              {label} panel. Its aria-labelledby names the {label} tab, which names it back.
            </span>
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
};

/** DataSourcesAdminModal.tsx:231 at HEAD: vertical default lg, the disabled tab keeps its title. */
const NowDataSources = (): ReactElement => (
  <div className='w-[220px] shrink-0 overflow-auto border-r border-border p-3'>
    <Tabs orientation='vertical' animatePanels={false} defaultValue='postgres'>
      <TabsList variant='default' size='lg' aria-label='Source type' className='w-full'>
        {SOURCE_TYPES.map(st => (
          <TabsTrigger
            key={st.id}
            value={st.id}
            disabled={st.disabled}
            title={st.disabled ? 'Coming soon' : undefined}
            className='disabled:pointer-events-auto disabled:cursor-default disabled:hover:bg-transparent aria-disabled:pointer-events-auto aria-disabled:cursor-default aria-disabled:hover:bg-transparent'
          >
            <span
              data-icon='inline-start'
              className='flex h-4 w-4 shrink-0 items-center justify-center'
            >
              {st.icon}
            </span>
            {st.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  </div>
);

/** The one-offs left after the rebase: Excel on the line variant (abc5d30b48), the whiteboard as is. */
const NowOneOffs = (): ReactElement => (
  <div className='flex flex-col items-start gap-4'>
    <UiTabs variant='line' size='sm' labels={['Sheet1', 'Sheet2']} />
    <Whiteboard />
  </div>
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
  'Ruled: the package default variant is the dashboard’s soft pill (32px tab, 12px padding, 14px text, 8px corners) and its active fill is accent (f7e9da10e5), equal to muted in all three themes.',
);
const D_ENCLOSED = D(
  'T-enclosed',
  'Ruled: raised tabs on a tinted track use the package enclosed variant, each row at the nearest package size (xs 24 to xl 40).',
);
const D_CLASSES = D(
  'T-classes',
  'Ruled: looks the package does not draw are a package variant plus dashboard classes; nothing is added to the package.',
);
const D_SEGMENTED = D(
  'T-segmented',
  'Ruled: SegmentedToggle draws the enclosed look (43bc648290). The 8 rows that switch a whole view moved to enclosed sm Tabs, the calendar range to enclosed xl (ad012c5f71). Five of the 8 remain after main removed the Dynamic Dashboard (#4161).',
);
const D_DATA_SOURCES = D(
  'tab8',
  'Ruled: the connect data source list is the default variant, size lg (e4653a9b24). The disabled Xyne Spaces source keeps main’s "Coming soon" title, takes no hover fill and cannot be selected (d7e8a60aec). The modal leaves when the branch rebases onto main, which removed the Dynamic Dashboard (#4161).',
);
const D_ONE_OFFS = D(
  'T-one-offs',
  'Ruled per the plan (abc5d30b48): Excel sheets line; Jira use cases enclosed lg, Jira preview default sm and WhatsApp default lg, whose screens main has since removed. The whiteboard page switcher stays hand-built on its own dark toolbar (tab1: A, leave as is).',
);
const D_PROJECT = D(
  'tab11',
  'Approved 28 Dec: the project page’s panels move onto the package under one root with the bar; no visible change, and Radix Tabs leaves the dashboard (d7e8a60aec).',
);

// ---------------------------------------------------------------------------------------------
// Groups

const GROUPS: readonly StoryGroup[] = [
  {
    id: 'soft',
    name: 'Soft pill, no track',
    category: 'Variants',
    sites: '15 lists + ui/Tabs (10 callers)',
    where: [
      'ui/Tabs/Tabs.tsx:41 (10 callers)',
      'Chat/ConversationHeader/ConversationHeader.tsx:758',
      'Chat/ThreadPannel.tsx:1217',
      'AIScreen/library/LibraryV2.tsx:251',
    ],
    mapping:
      "variant='default' (size default; ChannelCanvasList, ChannelCommandMenu on mobile and BriefFeaturesDialog lg; ComposerMenus sm)",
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
    sites: 16,
    where: [
      'AIScreen/CitationDocsPanel.tsx:196 (sm)',
      'Charts/VolumeChart.tsx:191 (sm)',
      'RecordingsScreen/components/RecordingWorkspaceHeader.tsx:119 (lg)',
      'RecordingDetailV2Screen/components/RecordingContentTabs.tsx:333 (xl)',
    ],
    mapping: "variant='enclosed', size per row: xs 1, sm 7, default 1, lg 2, xl 5",
    knobs: [sizeKnob('sm')],
    kind: 'look',
    what: 'A muted track with a white raised pill for the active tab, now with a sliding pill and 8px track corners. Each row takes the nearest package size (24, 28, 32, 36 or 40px).',
    why: 'This is the package enclosed variant, shadcn’s original default. The content switches (Citation Raw / Preview, file preview, Ask AI debugger) joined it in abc5d30b48.',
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
    sites: 6,
    where: [
      'AppsMarketplaceScreen/AppsMarketplaceScreen.tsx:106',
      'AIScreen/organization/OrganizationV2.tsx:251',
      'AIScreen/digitalTwin/tabs/DigitalTwinMemoriesTab.tsx:164',
      'Tickets/CalendarView/CalendarToolbar/CalendarToolbar.tsx:85 (xl)',
    ],
    mapping: "variant='enclosed' size='sm' (the calendar range size='xl')",
    kind: 'look',
    what: 'The green full-round sliding pill is now the enclosed raised pill on a muted track, with rounded-rectangle corners.',
    why: 'Eight rows that switch a whole view left SegmentedToggle for real Tabs, and the hand-built calendar range joined them (ad012c5f71). Main has since removed the Dynamic Dashboard (#4161) and with it three of them: the schema browser, table detail and component preview. SegmentedToggle itself, still used by 13 option pickers, draws the same enclosed look as aria-pressed buttons (43bc648290). Analytics names were rebuilt to match: SEGMENTED_TOGGLE / CHANGE_SEGMENT stayed on the DB visualizer (removed with the Dynamic Dashboard), the others became "prefix: label".',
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
      'Chat/BookmarksPanel/BookmarksPanel.tsx:290',
      'ReleaseDetailScreen/ReleaseDetailScreen.tsx:627',
      'RecordingsV2Screen/components/NoteTakerOverlay.tsx:901 (sm)',
      'ProjectDetailScreen/ProjectDetailScreen.tsx:494',
    ],
    mapping:
      "variant='line' size='lg' (NoteTakerOverlay and EditorToolbar sm) + tab 'flex-none'; the 1px rule is an inset shadow on the wrapper (or the list)",
    kind: 'look',
    what: 'The 2px coral bar under the active tab now slides between tabs. Tab text is medium weight, each tab has 14px side padding with 4px between tabs (main had bare text 24px apart), and the bar sits on a full-width 1px rule.',
    why: 'The package line variant plus dashboard classes for the full-width rule (28a2494189). The underline colour was primary on 7 of the 10 sites; the others (foreground, blue, grey) now follow the package.',
    decision: D_CLASSES,
    before: <OldUnderline />,
    now: <NowUnderline />,
    stage: 'wide',
  },
  {
    id: 'vertical',
    name: 'Vertical list in a side panel',
    category: 'Variants',
    sites: 5,
    where: [
      'Settings/Preferences/Preferences.tsx:1903',
      'xyne-desk/DeskSettings/DeskSettings.tsx:173 (and :197, sm)',
      'Apps/EditAppForm/EditAppForm.tsx:1353 (vertical when wide)',
      'xyne-desk/DeskInsights/DeskInsightsPanel.tsx:83 (enclosed)',
    ],
    mapping:
      "orientation='vertical' animatePanels={false} + variant='default' size='lg' list 'w-full'; Desk Insights variant='enclosed'",
    kind: 'look',
    what: 'Section lists are vertical package tabs: a 36px soft pill that slides between rows. Preferences keeps its 8px padding and 10px icon gap through tab classes; Desk Insights keeps a raised tab on a muted track.',
    why: 'Preferences, Edit app and Desk Settings share one look at size lg (09117ab940, 810c654c41). Orientation reaches Base UI, so Up and Down move between rows (f3b1dd2098). The data sources list is its own group below.',
    decision: D_SOFT,
    before: <OldVertical />,
    now: (
      <div className='w-52 p-2'>
        <UiTabs
          variant='default'
          size='lg'
          orientation='vertical'
          animatePanels={false}
          labels={['Appearance', 'Notifications', 'Shortcuts']}
          list='w-full'
          trigger='gap-2.5 px-[7px]'
        />
      </div>
    ),
  },
  {
    id: 'data-sources',
    name: 'Data sources list with a disabled source',
    category: 'Contexts',
    sites: '0 after the rebase (1 on this branch)',
    where: [
      'DynamicDashboard/DataSourcesAdminModal.tsx:237 (this branch only)',
      'its disabled tab at :239–244',
      'main removed the Dynamic Dashboard (#4161), this modal with it',
    ],
    mapping:
      "orientation='vertical' variant='default' size='lg' + disabled title='Coming soon' + 'aria-disabled:pointer-events-auto aria-disabled:cursor-default aria-disabled:hover:bg-transparent' (and the same three for disabled:)",
    kind: 'look',
    what: 'On this branch only: main removed the modal with the Dynamic Dashboard (#4161). The white raised card with a grey border becomes the soft accent pill, the panel loses its xyne-gray tint, and the disabled Xyne Spaces row is drawn at 50% opacity. Hovering it still shows "Coming soon", with no hover fill and a default cursor.',
    why: 'The user moved the connect data source tabs to the default variant. The package sets pointer-events none on disabled tabs, which hid main’s title tooltip, so the row turns pointer events back on and keeps the fill off. Click, Enter and Space leave Postgres selected; arrows still land on the row, as on main.',
    decision: D_DATA_SOURCES,
    before: <OldDataSources />,
    now: <NowDataSources />,
  },
  {
    id: 'project-page',
    name: 'Project page: bar and panels under one root',
    category: 'Contexts',
    sites: 1,
    where: [
      'ProjectDetailScreen/ProjectDetailScreen.tsx:486 (root)',
      'ProjectDetailScreen.tsx:494 (bar)',
      'ProjectDetailScreen.tsx:571 (first of 5 panels)',
    ],
    mapping:
      "<Tabs animatePanels={false}> around the bar and the card; TabsList variant='line' size='lg'; TabsContent className='text-[length:inherit] outline-hidden'",
    kind: 'logic',
    what: 'The bar looks the same as at the previous commit: the change from main’s 46px border-b-2 tabs to the line variant is the Underline group (28a2494189). The panels have no visible change: same 16px text, same layout, both entry modes (Projects and Release Manager). Each tab is now wired to its panel.',
    why: 'Main had two Radix roots, one for the bar and one for the panels, so the panels’ aria-labelledby named trigger ids that were not in the page and no tab had aria-controls. One package root pairs them both ways. Base UI renders only the active panel; Radix kept all three in the DOM, hidden. The panels were the last Radix Tabs in the dashboard.',
    decision: D_PROJECT,
    before: <OldProjectPage />,
    now: <NowProjectPage />,
    stage: 'wide',
  },
  {
    id: 'filters',
    name: 'Filter rows with a tinted active fill',
    category: 'Contexts',
    sites: 2,
    where: [
      'Activity/ActivityListView/ActivityListView.tsx:1242',
      'Chat/DirectMessages/DmsPage.tsx:538',
    ],
    mapping:
      "variant='default' size='lg' list 'px-3'; DMs indicatorClassName='bg-foreground/6'; Activity animated={false} + tab 'hover:bg-foreground/6! data-active:bg-foreground/6!'",
    kind: 'look',
    what: 'Real tabs that keep their soft foreground tint for the active and hover fill, with the tint carried by host classes. On DMs the tint slides; on Activity it switches instantly.',
    why: 'The tint reads on the glass panel; the muted fill did not (24158b2f48). Activity turns the slide off and tints the trigger; DMs tints the sliding indicator and uses a lighter 3% hover.',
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
        list='px-3'
        indicator='bg-foreground/6'
        trigger='flex-none group-data-[variant=default]/tabs-list:hover:bg-foreground/3'
      />
    ),
  },
  {
    id: 'one-offs',
    name: 'One-offs with their own colours',
    category: 'Contexts',
    sites: '2 (Excel moved, whiteboard kept)',
    where: [
      'FileViewer/ExcelViewer.tsx:311 (line, xs on mobile, sm)',
      'Call/CallWhiteboard/CallWhiteboard.tsx:793 (kept)',
      'Jira and WhatsApp rows moved too; main removed both screens',
    ],
    mapping: "Excel variant='line' size={isMobile ? 'xs' : 'sm'}; whiteboard unchanged",
    kind: 'look',
    what: 'The solid green Excel sheet buttons now draw the line variant, with no colour of their own. The whiteboard page switcher (white on a dark toolbar) is unchanged. The Jira black pill and emerald chips and the WhatsApp sky and rose buttons moved to package variants too, but main has since removed both screens.',
    why: 'Each one-off took the nearest package variant (abc5d30b48); the Excel sheets took line. The whiteboard sits on its own dark surface in every theme, so it stays hand-built (tab1: A).',
    decision: D_ONE_OFFS,
    before: <OldOneOffs />,
    now: <NowOneOffs />,
    stage: 'wide',
  },
];

export const TABS_STORY: ComponentStory = {
  id: 'tabs',
  status: 'migrated',
  summary:
    'Every tab row in the dashboard draws the @xyne/ui Tabs (default, enclosed and line, sizes xs to xl) and the active highlight slides. The project page’s panels moved onto the package too, so Radix Tabs is gone from the dashboard.',
  artifact: 'https://claude.ai/artifact/82og73uovp11TLYFeXqAH2',
  groups: GROUPS,
  behaviour: [
    {
      id: 'arrow-keys',
      title: 'Arrow keys select as they move (ui/Tabs only)',
      before:
        'The old Tabs had its own arrow-key handler that selected the next tab and moved focus.',
      now: 'The wrapper passes activateOnFocus to the package TabsList (ui/Tabs/Tabs.tsx:41), so arrows still select as they move; Home and End come from Base UI. Direct package rows move focus with the arrows and select on Enter or Space.',
      why: 'Keeps the old behaviour for the 10 callers of the ui/Tabs wrapper. Base UI alone moves focus without selecting.',
    },
    {
      id: 'roles',
      title: 'Roles and aria-current',
      before: 'role=tablist, role=tab, aria-selected and aria-current=page on the active tab.',
      now: 'Base UI role=tab with aria-selected; aria-current is gone. Rows that were hand-built buttons with aria-pressed (Citation Raw / Preview, composer scopes) or a radiogroup (file preview) became real tabs.',
      why: 'These are the Base UI semantics. Rows that are really segmented controls are meant to move to ToggleGroup; the notes list the tab-role test that would break.',
    },
    {
      id: 'aria-pairing',
      title: 'Tabs wired to their panels on the project page',
      before:
        'Two Radix roots: no tab had aria-controls, and each panel’s aria-labelledby named a trigger id that was not in the page. All three panels were in the DOM, two hidden.',
      now: 'One package root: the selected tab’s aria-controls names its panel and the panel’s aria-labelledby names the tab. Only the active panel is rendered. Headings, both entry modes and the keyboard (arrows move focus, Enter and Space select) are unchanged.',
      why: 'd7e8a60aec, QA clear on 28 Dec. Pictures before and after are pixel-identical.',
      decision: D_PROJECT,
    },
    {
      id: 'disabled-title',
      title: 'Disabled tab shows its title',
      before:
        'The disabled Xyne Spaces source was a disabled button with title "Coming soon" and a default cursor.',
      now: 'The package draws disabled tabs with pointer-events none, which would hide the title. The row turns pointer events back on, keeps the default cursor and no hover fill, so the title shows on hover; click, Enter and Space still do not select it.',
      why: 'Ruled: keep what main had (tab8). Base UI keeps disabled tabs focusable, so the arrows land on it, as they did on main. The modal leaves on the rebase: main removed the Dynamic Dashboard (#4161).',
      decision: D_DATA_SOURCES,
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
      now: 'One indicator slides to the active tab; panels slide too unless the root sets animatePanels={false}, which 10 roots do after the rebase, the project page among them. animated={false} restores the static fill, which the Activity filters use.',
      why: 'A Xyne edit of the package Tabs (motion), reduced-motion safe. No separate ruling recorded.',
    },
    {
      id: 'radix-removed',
      title: 'Radix Tabs removed',
      before: 'apps/dashboard depended on @radix-ui/react-tabs 1.1.21 for the project page.',
      now: 'No dashboard file imports it and it is out of apps/dashboard/package.json. The lockfile keeps 1.1.21 only for blend-design-system, radix-ui and excalidraw. The AI artifact sandbox preamble still names it as a string for generated apps.',
      why: 'd7e8a60aec. The sandbox string is not dashboard code and is unaffected.',
      kind: 'hidden',
    },
  ],
  tokens: TABS_TOKENS,
};
