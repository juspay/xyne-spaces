import { ReactElement, ReactNode, useState } from 'react';
import { Skeleton } from '@xyne/ui/components/skeleton';
import SearchSectionSkeleton from '@/components/Chat/ChatDirectory/SearchSectionSkeleton';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Skeleton playground. The @xyne/ui Skeleton with shape and radius controls. The dashboard's own
 * wrapper (components/ui/Skeleton, with its `tone` prop) was removed: every placeholder now uses
 * the package Skeleton, whose one Xyne edit is motion-reduce:animate-none. With "Dashboard usage"
 * on, the tables show each look before the migration and as it ships now
 * (https://claude.ai/artifact/WZnegS4kNYVd8yMMu1VQKF).
 */

// Literal classes so Tailwind generates them.
const SHAPE_LIST = [
  ['text line', 'h-4 w-48'],
  ['short line', 'h-3 w-24'],
  ['avatar', 'size-10'],
  ['icon square', 'size-8'],
  ['card', 'h-32 w-72'],
  ['full-width row', 'h-4 w-full max-w-[320px]'],
] as const;
type Shape = (typeof SHAPE_LIST)[number][0];
const SHAPES = Object.fromEntries(SHAPE_LIST) as Record<Shape, string>;
const SHAPE_NAMES: Shape[] = SHAPE_LIST.map(([name]) => name);

const RADII = [
  '(none: base rounded-md)',
  'rounded',
  'rounded-lg',
  'rounded-xl',
  'rounded-2xl',
  'rounded-[10px]',
  'rounded-full',
] as const;
type Radius = (typeof RADII)[number];

/** The old strong look, for the "before" side of the search tab only (the utility was deleted). */
const STRONG_BAR =
  'bg-[linear-gradient(90deg,hsl(var(--muted-foreground)/0.38),hsl(var(--muted-foreground)/0.18))]';

interface Settings {
  shape: Shape;
  radius: Radius;
  className: string;
}

const DEFAULTS: Settings = {
  shape: 'text line',
  radius: '(none: base rounded-md)',
  className: '',
};

const classesOf = (s: Settings): string =>
  cn(SHAPES[s.shape], s.radius.startsWith('(') ? '' : s.radius, s.className);

const toCode = (s: Settings): string => {
  const callSite = classesOf(s);
  return [
    "import { Skeleton } from '@xyne/ui/components/skeleton';",
    '',
    `<Skeleton className='${callSite}' />`,
  ].join('\n');
};

const Radius = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, r] = useMeasured(
    el => getComputedStyle(el).borderTopLeftRadius,
    root => root.firstElementChild as HTMLElement | null,
  );
  return (
    <div className='flex w-full flex-col items-center gap-2'>
      <div ref={ref} className='flex w-full justify-center'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>
        corner {!r ? '–' : parseFloat(r) > 9999 ? 'full (circle)' : px(r)}
      </span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Skeleton reads (packages/xyne-ui/src/components/skeleton/index.tsx). */
export const SKELETON_TOKENS: readonly TokenUse[] = [
  { token: 'muted', uses: ['fill (pulses between 100% and 50% opacity)'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

/** The dashboard Skeleton before the migration: a template string, so rounded-md beat the call site. */
const Old = ({ className }: { className?: string }): ReactElement => (
  <div className={`animate-pulse rounded-md bg-muted ${className ?? ''}`} />
);

const pair = (cls: string): Pick<Look, 'today' | 'planned'> => ({
  today: (
    <Radius>
      <Old className={cls} />
    </Radius>
  ),
  planned: (
    <Radius>
      <Skeleton className={cls} />
    </Radius>
  ),
});

export const RADIUS_LOOKS: Look[] = [
  {
    id: 'avatar',
    name: 'Avatar circle',
    where:
      '11 sites at HEAD: ActivityListView:865, RunHistory:186, VersionHistory:101, ColumnSkeleton:33, TicketListView:808, DigitalTwinProposalsTab:146, AgentPeopleTabV2:451, OrganizationV2:296, CallListSkeletonV2:18–19, BriefSkeleton:25',
    ...pair('size-8 shrink-0 rounded-full'),
    mapping: "className='size-8 shrink-0 rounded-full'",
    note: 'Today 6px (rounded-md wins by CSS order); stock is a circle.',
  },
  {
    id: 'icon',
    name: 'Icon square',
    where:
      '14 rounded-lg sites: DigitalTwinProposalsTab:141, LibraryCard:169, SkillContextTabV2:181, AddSkillList:60, BrowseDialog:92, DetailListCard:162, CallListSkeleton(V2):11',
    ...pair('size-8 shrink-0 rounded-lg'),
    mapping: "className='size-8 shrink-0 rounded-lg'",
    note: '6px → 8px',
  },
  {
    id: 'slab-2xl',
    name: 'Card slab, rounded-2xl',
    where:
      '16 sites: detail-page headers (h-32 w-full rounded-2xl: ClawAgentDetailV2:138, ClawMcpDetailV2:225, ClawSkillDetailV2:115, ClawSubagentDetailV2:96), ClawSettingsScreen:272, PeopleTab:94, AgentPromptVersions:216–217, DigitalTwinSettingsTab:69–70, LocalHarnessSection:275–276',
    ...pair('h-16 w-56 rounded-2xl'),
    mapping: "className='h-32 w-full rounded-2xl'",
    note: '6px → 16px',
  },
  {
    id: 'rounded',
    name: 'Line with rounded',
    where: '5 sites: DigitalTwinProposalsTab:143–144, ActiveRecordingView:191/203/204',
    ...pair('h-3 w-32 rounded'),
    mapping: "className='h-3 w-32 rounded'",
    note: '6px → 4px',
  },
  {
    id: 'ten',
    name: 'Key row, rounded-[10px]',
    where: '2 sites: AgentKeysDialog:220–221',
    ...pair('h-11 w-56 rounded-[10px]'),
    mapping: "className='h-11 w-full rounded-[10px]'",
    note: '6px → 10px',
  },
  {
    id: 'xl',
    name: 'KPI tile, rounded-xl',
    where: '16 sites, unchanged: KPI tiles h-[104px], h-[84px], h-80, detail headers size-10',
    ...pair('h-16 w-56 rounded-xl'),
    mapping: "className='h-[104px] w-full rounded-xl'",
    note: 'Already 12px today (rounded-xl comes after rounded-md in the build).',
  },
];

const both = (today: ReactNode, planned: ReactNode): Pick<Look, 'today' | 'planned'> => ({
  today,
  planned,
});
const bar = 'h-3 rounded';

/** The 12 looks the Skeleton plan inventories, in its order. */
export const LOOKS: Look[] = [
  {
    id: 'rows',
    name: '1. List rows',
    where:
      'Activity list, Calls, Recordings, Browse dialogs: a size-8 square that asks rounded-full or rounded-lg, beside two text bars',
    ...both(
      <div className='flex w-56 flex-col gap-3'>
        {['rounded-full', 'rounded-lg'].map(r => (
          <div key={r} className='flex items-center gap-3'>
            <Old className={cn('size-8 shrink-0', r)} />
            <div className='flex flex-1 flex-col gap-1.5'>
              <Old className='h-3.5 w-32' />
              <Old className='h-3 w-20' />
            </div>
          </div>
        ))}
      </div>,
      <div className='flex w-56 flex-col gap-3'>
        {['rounded-full', 'rounded-lg'].map(r => (
          <div key={r} className='flex items-center gap-3'>
            <Skeleton className={cn('size-8 shrink-0', r)} />
            <div className='flex flex-1 flex-col gap-1.5'>
              <Skeleton className='h-3.5 w-32' />
              <Skeleton className='h-3 w-20' />
            </div>
          </div>
        ))}
      </div>,
    ),
    mapping: "<Skeleton className='size-8 shrink-0 rounded-full' /> …",
    note: 'Squares become circles (rounded-full) or 8px (rounded-lg).',
  },
  {
    id: 'header',
    name: '2. Detail-page header',
    where:
      'Agent, MCP, Skill and Subagent detail and edit: 40px icon, title bar, subtitle bar, 128px card',
    ...both(
      <div className='flex w-64 flex-col gap-3'>
        <div className='flex items-center gap-3'>
          <Old className='size-10 rounded-xl' />
          <div className='flex flex-col gap-1.5'>
            <Old className='h-5 w-40' />
            <Old className='h-3.5 w-52' />
          </div>
        </div>
        <Old className='h-20 w-full rounded-2xl' />
      </div>,
      <div className='flex w-64 flex-col gap-3'>
        <div className='flex items-center gap-3'>
          <Skeleton className='size-10 rounded-xl' />
          <div className='flex flex-col gap-1.5'>
            <Skeleton className='h-5 w-40' />
            <Skeleton className='h-3.5 w-52' />
          </div>
        </div>
        <Skeleton className='h-20 w-full rounded-2xl' />
      </div>,
    ),
    mapping: 'size-10 rounded-xl · h-6 w-52 · h-4 w-80 · h-32 w-full rounded-2xl',
    note: 'Card shown shorter here. Its corner goes 6px → 16px; the icon stays 12px.',
  },
  {
    id: 'slab',
    name: '3. Slab',
    where: 'Control panel overview, Digital twin tabs, AI admin tabs: KPI tiles, charts and cards',
    ...both(
      <div className='flex gap-2'>
        <Old className='h-16 w-28 rounded-xl' />
        <Old className='h-16 w-28 rounded-2xl' />
      </div>,
      <div className='flex gap-2'>
        <Skeleton className='h-16 w-28 rounded-xl' />
        <Skeleton className='h-16 w-28 rounded-2xl' />
      </div>,
    ),
    mapping: 'h-[104px] w-full rounded-xl · h-56 w-full rounded-2xl',
    note: 'rounded-xl unchanged (12px); rounded-2xl 6px → 16px.',
  },
  {
    id: 'lines',
    name: '4. Text lines',
    where:
      'ui/Table TableLoading: Control panel runs, Secrets, prices (rows × columns of h-4 bars)',
    ...both(
      <div className='grid w-64 grid-cols-3 gap-2'>
        {Array.from({ length: 6 }, (_, i) => (
          <Old key={i} className='h-4 w-full' />
        ))}
      </div>,
      <div className='grid w-64 grid-cols-3 gap-2'>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className='h-4 w-full' />
        ))}
      </div>,
    ),
    mapping: "<Skeleton className='h-4 w-full' /> (no radius: unchanged)",
  },
  {
    id: 'muted-bar',
    name: '5. Hand-made muted bar',
    where:
      'File viewer, Your activity panel (UserActivityPanel:318–321): were bg-muted rounded animate-pulse divs',
    ...both(
      <div className='flex w-56 items-start gap-2'>
        <div className='mt-0.5 size-4 shrink-0 animate-pulse rounded bg-muted' />
        <div className='flex flex-1 flex-col gap-1.5'>
          <div className='h-4 w-3/4 animate-pulse rounded bg-muted' />
          <div className='h-3 w-1/2 animate-pulse rounded bg-muted' />
        </div>
      </div>,
      <div className='flex w-56 items-start gap-2'>
        <Skeleton className='mt-0.5 size-4 shrink-0 rounded' />
        <div className='flex flex-1 flex-col gap-1.5'>
          <Skeleton className='h-4 w-3/4 rounded' />
          <Skeleton className='h-3 w-1/2 rounded' />
        </div>
      </div>,
    ),
    mapping: "<Skeleton className='h-4 w-3/4 rounded' />",
    note: 'Same look; the div becomes a Skeleton.',
  },
  {
    id: 'faint',
    name: '6. Faint fill',
    where:
      'EnvironmentsView:951 and SandboxProfileForm:1125 (were bg-muted/30), PdfThumbnails:136 (was bg-muted/60); now the default fill. ComponentTile, a fourth site, was deleted on main (#4161) and drops out on rebase',
    ...both(
      <div className='flex gap-2'>
        <div className='h-16 w-28 animate-pulse rounded-xl bg-muted/30' />
        <div className='h-16 w-28 animate-pulse rounded bg-muted/60' />
      </div>,
      <div className='flex gap-2'>
        <Skeleton className='h-16 w-28 rounded-xl' />
        <Skeleton className='h-16 w-28 rounded' />
      </div>,
    ),
    mapping: "<Skeleton className='h-32 rounded-xl' />",
    note: 'The faint fills (bg-muted/30, /60, /80, /40) and the opacity-60 fades were removed on 17 Dec: every placeholder is the default look.',
  },
  {
    id: 'chip',
    name: '7. Label chip',
    where:
      'Recording and call labels: LabelPicker:226, CallCard:276, RecordingsV2Pill:526 (were h-6 w-14 animate-pulse rounded-lg bg-muted)',
    ...both(
      <div className='flex gap-1.5'>
        {[0, 1, 2].map(i => (
          <span key={i} className='h-6 w-14 shrink-0 animate-pulse rounded-lg bg-muted' />
        ))}
      </div>,
      <div className='flex gap-1.5'>
        {[0, 1, 2].map(i => (
          <Skeleton key={i} className='h-6 w-14 shrink-0 rounded-lg' />
        ))}
      </div>,
    ),
    mapping: "<Skeleton className='h-6 w-14 shrink-0 rounded-lg' />",
    note: 'The source asks rounded-lg (8px), not a full pill.',
  },
  {
    id: 'image',
    name: '8. Image or file square',
    where:
      'Attachment thumbnail (MessageAttachment:257) and the InternalMessagePreview image (:177) are Skeletons. The LinkPreview OG image (LinkPreview:269, dead code behind a false flag) is still the hand-made absolute inset-0 animate-pulse bg-muted (D6: left in place).',
    ...both(
      <div className='relative aspect-2/1 w-40 overflow-hidden rounded-xl'>
        <div className='absolute inset-0 animate-pulse bg-muted' />
      </div>,
      <div className='relative aspect-2/1 w-40 overflow-hidden rounded-xl'>
        <Skeleton className='absolute inset-0 rounded-none' />
      </div>,
    ),
    mapping: "<Skeleton className='absolute inset-0 rounded-none' />",
    note: 'The parent clips the corners, so the radius does not show.',
  },
  {
    id: 'two-tone',
    name: '9. Two-tone (broken)',
    where:
      'InlineCsvFile:138–140, MessageAttachment:596–600: were bg-accent bars on a bg-muted card; invisible because accent = muted',
    ...both(
      <div className='h-[96px] w-56 animate-pulse space-y-2 rounded-lg border border-border bg-muted p-3'>
        <div className={cn(bar, 'w-full bg-accent')} />
        <div className={cn(bar, 'w-full bg-accent')} />
        <div className={cn(bar, 'w-4/5 bg-accent')} />
      </div>,
      <div className='h-[96px] w-56 space-y-2 rounded-lg border border-border p-3'>
        <Skeleton className={cn(bar, 'w-full')} />
        <Skeleton className={cn(bar, 'w-full')} />
        <Skeleton className={cn(bar, 'w-4/5')} />
      </div>,
    ),
    mapping: 'card without the fill; bars as <Skeleton> (D5)',
    note: 'InlineCsvFile:138 and MessageAttachment:596: bg-accent bars on a bg-muted card were equal tokens, so nothing showed; now visible muted bars. Shot 23 Dec for the CSV card; the text-file card only mounts inside a call message and was not reachable.',
  },
  {
    id: 'search',
    name: '10. Search shimmer',
    where:
      '⌘K and the search page: SearchSectionSkeleton, SearchResults:1512, AiAnswerCard:58 (was a still gradient; now the default pulse)',
    ...both(
      <div className='flex w-56 flex-col gap-1.5'>
        <span className={cn('block h-4 w-16 rounded', STRONG_BAR)} />
        <span className={cn('block h-3 w-40 rounded', STRONG_BAR)} />
      </div>,
      <div className='flex w-56 flex-col gap-1.5'>
        <Skeleton className='h-4 w-16 rounded' />
        <Skeleton className='h-3 w-40 rounded' />
      </div>,
    ),
    mapping:
      "<Skeleton className='h-3 w-40 rounded-md' /> (SearchSectionSkeleton, SearchResults count bar, AiAnswerCard)",
    note: 'The strong tone was removed on 17 Dec; these bars pulse like every other placeholder.',
  },
  {
    id: 'wrapper',
    name: '11. Pulsing wrapper',
    where:
      'CanvasPreview (components/Canvas/CanvasPreview:120–129) and DeskMetricsDashboard:2896–2903: the whole container used to pulse',
    ...both(
      <div className='flex w-56 animate-pulse flex-col gap-2'>
        <div className='h-4 w-24 rounded bg-muted' />
        <div className='h-12 w-full rounded-lg bg-muted' />
      </div>,
      <div className='flex w-56 flex-col gap-2'>
        <Skeleton className='h-4 w-24 rounded' />
        <Skeleton className='h-12 w-full rounded-lg' />
      </div>,
    ),
    mapping: 'drop the container pulse; each block a <Skeleton>',
    note: 'D9 (ruled 23 Dec): the card border and background hold still; only the bars pulse. In CanvasPreview the icon tile is itself a Skeleton, so the icon still pulses.',
  },
  {
    id: 'invisible',
    name: '12. Invisible (broken)',
    where: 'RolesSidebar:59 ×5: h-9 rounded-[10px] animate-pulse with no fill',
    ...both(
      <div className='flex w-48 flex-col gap-1'>
        <div className='h-9 animate-pulse rounded-[10px]' />
        <span className='text-[10px] text-muted-foreground'>(draws nothing)</span>
      </div>,
      <Skeleton className='h-9 w-48 rounded-[10px]' />,
    ),
    mapping: "<Skeleton className='h-9 rounded-[10px]' /> (D5: it now draws)",
    note: 'RolesSidebar:59 draws nothing before; now a visible muted bar.',
  },
];

/** The hub's applied rulings (decisions/skeleton-D1..D11), chosen option only. */
export const DECISIONS: Decision[] = [
  {
    title: 'D1 · Accept the 48 radius changes — ruled: accept (23 Dec)',
    detail: 'Each call site gets the radius it asks for; rounded-xl sites already rendered 12px.',
    options: [
      {
        label: '11 circles, 14 at 8px, 16 at 16px, 5 at 4px, 2 at 10px',
        preview: (
          <Radius>
            <Skeleton className='size-10 rounded-full' />
          </Radius>
        ),
      },
    ],
  },
  {
    title: 'D2 · Keep the dashboard import path — ruled, superseded 17 Dec',
    detail:
      'The dashboard Skeleton wrapper was deleted on 17 Dec; every importer takes @xyne/ui/components/skeleton directly.',
    options: [
      {
        label:
          'Superseded on 17 Dec: the wrapper was deleted and every importer now imports @xyne/ui/components/skeleton',
      },
    ],
  },
  {
    title: 'D3 · Stop the pulse under reduced motion — ruled',
    detail: 'Now in the package Skeleton; turn on “Reduce motion” in macOS to see it.',
    options: [
      {
        label: 'motion-reduce:animate-none in the package Skeleton',
        preview: <Skeleton className='h-4 w-32' />,
      },
    ],
  },
  {
    title: 'D4 · Search shimmer as a wrapper tone — ruled, removed 17 Dec',
    detail:
      'Search bars, the count bar and the AI answer card use the default pulsing Skeleton; the search-skeleton-bar utility is deleted.',
    options: [
      {
        label: 'tone=strong is gone: search bars use the default pulsing look',
        preview: <Skeleton className='h-3 w-40' />,
      },
    ],
  },
  {
    title: 'D5 · Fix the three placeholders that drew nothing — ruled: accept (23 Dec)',
    detail:
      'RolesSidebar rows, the CSV file card and the text-file card now draw muted bars. Ruled 23 Dec: accept.',
    options: [
      {
        label: 'RolesSidebar, InlineCsvFile and MessageAttachment now draw muted bars',
        preview: <Skeleton className='h-9 w-40 rounded-[10px]' />,
      },
    ],
  },
  {
    title: 'D6 · Dead or unreachable skeletons — ruled: they stay (23 Dec)',
    detail:
      'QueryBody default, the LinkPreview image, Summary and DigitalTwinSettingsTab stay. Removing them is not part of this PR (23 Dec).',
    options: [
      {
        label:
          'Left in place and listed: QueryBody default, LinkPreview image, Summary, DigitalTwinSettingsTab. Removing them is not part of this PR.',
      },
    ],
  },
  {
    title: 'D7 · Hand-made placeholders move onto Skeleton — ruled',
    detail:
      'Hand-made animate-pulse divs became Skeletons (23 files); sizes and radii kept, faint fills dropped.',
    options: [
      {
        label:
          '23 files; the faint fills they kept were stripped on 17 Dec; no-radius ones got rounded-none',
      },
    ],
  },
  {
    title: 'D8 · SdlcFolderPage start page — ruled, done (skeleton-08)',
    detail:
      'The two bars on the start page (SdlcFolderPage:2528–2529) use the package Skeleton. Hand-made pulse blocks still left: SearchResults:1804–1807 (avatar circle and two bars) and SearchResultsV2:48–51 (knowledge-base search rows).',
    options: [
      { label: 'Migrated; SearchResults:1804–1807 and SearchResultsV2:48–51 are still hand-made' },
    ],
  },
  {
    title: 'D9 · Pulsing containers — ruled: proceed with recommended (23 Dec)',
    detail:
      'CanvasPreview and DeskMetricsDashboard pulse the bars, not the card (ruled 23 Dec). The CanvasPreview icon tile is itself a Skeleton, so it still pulses.',
    options: [
      { label: 'CanvasPreview and DeskMetricsDashboard pulse the bars, not the card (086c662644)' },
    ],
  },
  {
    title: 'D10 · Cmd+K AI answer card takes the search tone — ruled, removed 17 Dec',
    detail: 'The three AiAnswerCard lines are default Skeletons, like the rest of search.',
    options: [
      {
        label: "AiAnswerCard's three lines are default again",
        preview: <Skeleton className='h-3 w-48' />,
      },
    ],
  },
  {
    title: 'D11 · Package file stays stock — ruled',
    detail: 'The package file has one Xyne edit, motion-reduce:animate-none; no variants or sizes.',
    options: [
      {
        label:
          'Amended 17 Dec: one Xyne edit, motion-reduce:animate-none, now in the package file; no variants or sizes',
      },
    ],
  },
];

export const SkeletonPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const callSite = cn(SHAPES[s.shape], s.radius.startsWith('(') ? '' : s.radius, s.className);

  const tokens = <TokensTable component='Skeleton' tokens={SKELETON_TOKENS} />;
  const notes = (
    <Note>
      The package Skeleton is shadcn base-nova: a <code>div</code> with{' '}
      <code>animate-pulse rounded-md bg-muted</code> and <code>data-slot=&quot;skeleton&quot;</code>
      , plus one Xyne edit, <code>motion-reduce:animate-none</code> (D3). The dashboard wrapper (
      <code>components/ui/Skeleton</code>, with its <code>tone</code> prop) was removed on 17 Dec:
      it only added that class and the search tone, and the team chose one default look for every
      placeholder, so the faint fills and the search gradient are gone too. Because the package
      merges classes, a call site’s radius wins over <code>rounded-md</code>: 48 of 182 placeholders
      changed corner (D1). 23 files of hand-made pulse bars and the pulsing-wrapper cards moved onto
      it; the three placeholders that drew nothing now draw (D5). SdlcFolderPage (D8) moved in
      skeleton-08. Rulings: hub <code>decisions/skeleton-D1..D11</code>. Plan:{' '}
      <code>https://claude.ai/artifact/WZnegS4kNYVd8yMMu1VQKF</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Radius>
          <Skeleton className={classesOf(s)} />
        </Radius>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard now · the same package Skeleton (no wrapper)'
      dashboardPreview={
        <Radius>
          <Skeleton className={callSite} />
        </Radius>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <SelectControl
              label='shape (className)'
              value={s.shape}
              options={SHAPE_NAMES}
              onChange={v => set('shape', v)}
              hint={SHAPES[s.shape]}
            />
            <SelectControl
              label='radius (className)'
              value={s.radius}
              options={RADII}
              onChange={v => set('radius', v)}
              hint='Turn on Dashboard usage to see today’s Skeleton ignore it'
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='opacity-60'
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'shapes',
          label: 'Shapes',
          content: (
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3' data-inspect-root>
              {SHAPE_NAMES.map(shape => (
                <button
                  key={shape}
                  type='button'
                  onClick={() => set('shape', shape)}
                  data-track-category='ComponentsPlayground'
                  data-track-name='Pick Skeleton shape'
                  className={cn(
                    'flex flex-col items-center gap-3 rounded-lg border border-border p-5 hover:bg-muted/40',
                    s.shape === shape && 'border-ring',
                  )}
                >
                  <Skeleton
                    className={cn(SHAPES[shape], s.radius.startsWith('(') ? '' : s.radius)}
                  />
                  <span className='font-mono text-[11px] text-muted-foreground'>{shape}</span>
                </button>
              ))}
            </div>
          ),
        },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
      compareSections={[
        {
          id: 'looks',
          label: 'Dashboard usage',
          content: (
            <Block
              title='Today’s looks, from the plan'
              description='The 12 looks the plan inventories (182 Skeletons in 60 files, plus 32 hand-made blocks), now migrated. Before is each site’s old classes; Now is the shipped package Skeleton. Screenshots of every occurrence are on the plan.'
            >
              <LooksTable
                looks={LOOKS.map(l => ({ ...l, migrated: 'shipped' }))}
                todayLabel='Before'
                plannedLabel='Now: the package Skeleton'
              />
            </Block>
          ),
        },
        {
          id: 'radius',
          label: 'Radius changes',
          content: (
            <Block
              title='48 of 182 placeholders change corner'
              description='Before, a call site’s radius lost to rounded-md by CSS order (except rounded-xl); the package merge lets it win (D1, applied). One row per radius the call sites ask for.'
            >
              <LooksTable
                looks={RADIUS_LOOKS.map(l => ({ ...l, migrated: 'shipped' }))}
                todayLabel='Before'
                plannedLabel='Now: the package Skeleton'
              />
            </Block>
          ),
        },
        {
          id: 'search-default',
          label: 'Search: strong → default',
          content: (
            <Block
              title='Search skeleton: strong vs default'
              description='The real SearchSectionSkeleton, which now renders default. Left re-applies the old strong look (the muted-foreground gradient, no pulse) to its bars; right is what ships now.'
            >
              <div className='grid grid-cols-2 gap-4'>
                {(['Before: strong', 'Now: default'] as const).map(label => (
                  <div key={label} className='flex flex-col gap-2'>
                    <p className='text-xs font-medium text-muted-foreground'>{label}</p>
                    <div
                      className={cn(
                        'flex flex-col gap-4 rounded-lg border border-border bg-background p-3',
                        label === 'Before: strong' &&
                          `[&_[data-slot=skeleton]]:${STRONG_BAR} [&_[data-slot=skeleton]]:animate-none [&_[data-slot=skeleton]]:bg-transparent`,
                      )}
                    >
                      {(['message', 'ticket', 'file'] as const).map(variant => (
                        <div key={variant} className='flex flex-col gap-1'>
                          <p className='text-[11px] tracking-wide text-muted-foreground uppercase'>
                            {variant}
                          </p>
                          <SearchSectionSkeleton rows={2} variant={variant} />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Block>
          ),
        },
        { id: 'decisions', label: 'Decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
