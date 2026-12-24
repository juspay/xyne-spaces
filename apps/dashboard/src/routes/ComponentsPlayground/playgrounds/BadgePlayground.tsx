import { ComponentProps, ReactElement, ReactNode, useState } from 'react';
import { Badge } from '@xyne/ui/components/badge';
import { Button } from '@xyne/ui/components/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { CircleIcon, StarIcon, XIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Badge playground. The @xyne/ui Badge with every prop (including the success and info tints
 * added in the working tree, uncommitted), and, with "Dashboard usage" on, the look of the old
 * dashboard Badge next to it plus the migration plan's looks and open decisions
 * (https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG). components/ui/Badge is being deleted by the
 * last migration batch, so the old look is kept here as a copied "before" (`DashBadge` below).
 */

// The old components/ui/Badge, copied: that file is deleted by the Badge migration's last batch.
const dashBadgeVariants = cva(
  'inline-flex items-center justify-center rounded-full border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] transition-[color,box-shadow] overflow-hidden',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/90',
        primary:
          'border-transparent bg-blue-600 text-white [a&]:hover:bg-blue-600/90 focus-visible:ring-blue-600/20 dark:focus-visible:ring-blue-600/40 dark:bg-blue-600/60',
        secondary:
          'border-transparent bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90',
        destructive:
          'border-transparent bg-destructive text-white [a&]:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60',
        success:
          'border-transparent bg-[#57AB02] text-white [a&]:hover:bg-[#57AB02]/90 focus-visible:ring-[#57AB02]/20 dark:focus-visible:ring-[#57AB02]/40 dark:bg-[#57AB02]/60',
        outline: 'text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export const DashBadge = ({
  className,
  variant,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof dashBadgeVariants>): ReactElement => (
  <span data-slot='badge' className={cn(dashBadgeVariants({ variant }), className)} {...props} />
);

const VARIANTS = [
  'default',
  'secondary',
  'destructive',
  'outline',
  'ghost',
  'link',
  'success',
  'info',
] as const;
type Variant = (typeof VARIANTS)[number];
const DASH_VARIANTS = [
  'default',
  'primary',
  'secondary',
  'destructive',
  'success',
  'outline',
] as const;
type DashVariant = (typeof DASH_VARIANTS)[number];
const ICONS = ['none', 'inline-start', 'inline-end'] as const;
type IconPos = (typeof ICONS)[number];
const RENDERS = ['span', 'a', 'button'] as const;
type RenderAs = (typeof RENDERS)[number];

interface Settings {
  variant: Variant;
  label: string;
  icon: IconPos;
  render: RenderAs;
  invalid: boolean;
  className: string;
  dashVariant: DashVariant;
}

const DEFAULTS: Settings = {
  variant: 'default',
  label: 'Badge',
  icon: 'none',
  render: 'span',
  invalid: false,
  className: '',
  dashVariant: 'default',
};

const content = (s: Settings): ReactNode => (
  <>
    {s.icon === 'inline-start' && <StarIcon data-icon='inline-start' />}
    {s.label}
    {s.icon === 'inline-end' && <StarIcon data-icon='inline-end' />}
  </>
);

// Elements for Base UI's render prop: the badge's props (children included) are merged onto them.
const AsLink = ({ children, ...props }: ComponentProps<'a'>): ReactElement => (
  <a {...props} href='#badge'>
    {children}
  </a>
);
const AsButton = ({ children, ...props }: ComponentProps<'button'>): ReactElement => (
  <button {...props} type='button'>
    {children}
  </button>
);
const renderAs = (el: RenderAs): ReactElement | undefined =>
  el === 'a' ? <AsLink /> : el === 'button' ? <AsButton /> : undefined;

const StockBadge = ({ s }: { s: Settings }): ReactElement => (
  <Badge
    variant={s.variant}
    className={s.className || undefined}
    aria-invalid={s.invalid || undefined}
    render={renderAs(s.render)}
  >
    {content(s)}
  </Badge>
);

const toCode = (s: Settings): string => {
  const props = [
    s.variant !== 'default' && `variant='${s.variant}'`,
    s.render !== 'span' &&
      `render={<${s.render}${s.render === 'a' ? " href='…'" : " type='button'"} />}`,
    s.invalid && 'aria-invalid',
    s.className && `className='${s.className}'`,
  ].filter(Boolean);
  const icon = "<StarIcon data-icon='" + s.icon + "' />";
  const inner =
    s.icon === 'inline-start'
      ? `${icon}${s.label}`
      : s.icon === 'inline-end'
        ? `${s.label}${icon}`
        : s.label;
  return `import { Badge } from '@xyne/ui/components/badge';\n\n<Badge${props.length ? ` ${props.join(' ')}` : ''}>${inner}</Badge>`;
};

/** Shows the rendered height of the badge inside, measured live. */
const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, h] = useMeasured(
    el => el.getBoundingClientRect().height,
    root => root.querySelector<HTMLElement>('[data-slot=badge]'),
  );
  return (
    <div className='flex flex-col items-center gap-2'>
      <div ref={ref} className='flex'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>
        {h !== null ? px(h) : '–'} tall
      </span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Badge reads (packages/xyne-ui/src/components/badge/index.tsx). */
export const BADGE_TOKENS: readonly TokenUse[] = [
  { token: 'primary', uses: ['default: fill (80% on hover as a link)', 'link: text'] },
  { token: 'primary-foreground', uses: ['default: text'] },
  { token: 'secondary', uses: ['secondary: fill (80% on hover as a link)'] },
  { token: 'secondary-foreground', uses: ['secondary: text'] },
  {
    token: 'destructive',
    uses: [
      'destructive: tint at 10% (20% on hover) and text',
      'aria-invalid: border and ring at 20%',
    ],
    dormant: 'tint at 20% in .dark hosts only',
  },
  { token: 'border', uses: ['outline: border'] },
  { token: 'foreground', uses: ['outline: text'] },
  {
    token: 'muted',
    uses: ['outline as a link and ghost: hover fill'],
    dormant: 'ghost hover at 50% in .dark',
  },
  { token: 'muted-foreground', uses: ['outline as a link and ghost: hover text'] },
  { token: 'ring', uses: ['focus ring at 50% and border on keyboard focus'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const Count = ({ n, className }: { n: number; className?: string }): ReactElement => (
  <span className={className}>{n}</span>
);

const LOOKS: Look[] = [
  {
    id: 'neutral-secondary',
    migrated: 'label badges (B3–B4)',
    name: 'Neutral label, secondary',
    where:
      '17 neutral sites in all. Secondary: BoardConfigCopyScreen:379, AuditTab:189, RequestsTab:791, ScheduledTab:267, AdminTable:40, CallsTab:348',
    today: <DashBadge variant='secondary'>Admin</DashBadge>,
    planned: <Badge variant='secondary'>Admin</Badge>,
    mapping: "variant='secondary'",
    note: 'No call-site change. 20px instead of 22px.',
  },
  {
    id: 'neutral-outline',
    migrated: 'label badges (B3–B4)',
    name: 'Neutral label, outline',
    where:
      'DuplicateTicketsBanner:128, KnowledgeTab:181, :226, SettingsScreen:626 (+ text-muted-foreground), UsageTables:469 (+ capitalize)',
    today: (
      <>
        <DashBadge variant='outline'>Duplicate</DashBadge>
        <DashBadge variant='outline' className='text-muted-foreground'>
          Optional
        </DashBadge>
      </>
    ),
    planned: (
      <>
        <Badge variant='outline'>Duplicate</Badge>
        <Badge variant='outline' className='text-muted-foreground'>
          Optional
        </Badge>
      </>
    ),
    mapping: "variant='outline'",
  },
  {
    id: 'date-pill',
    migrated: 'label badges (B3–B4)',
    name: 'Date pill, outline on background',
    where: 'DatePill:81',
    today: (
      <DashBadge variant='outline' className='bg-background'>
        Today
      </DashBadge>
    ),
    planned: (
      <Badge variant='outline' className='bg-background'>
        Today
      </Badge>
    ),
    mapping: "variant='outline' className='bg-background'",
  },
  {
    id: 'mono',
    migrated: 'AI admin and library labels (B5)',
    name: 'Mono id, secondary',
    where: 'ScheduledTab:262',
    today: (
      <DashBadge variant='secondary' className='font-mono'>
        0 9 * * 1
      </DashBadge>
    ),
    planned: (
      <Badge variant='secondary' className='font-mono'>
        0 9 * * 1
      </Badge>
    ),
    mapping: "variant='secondary' className='font-mono'",
  },
  {
    id: 'tiny',
    migrated: 'AI admin and library labels (B5)',
    name: 'Tiny neutral label, 10px',
    where: 'McpV2:149 ("OAuth")',
    today: (
      <DashBadge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
        OAuth
      </DashBadge>
    ),
    planned: (
      <Badge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
        OAuth
      </Badge>
    ),
    mapping: "variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'",
    note: 'Or the sm size, if decision 5 adds one.',
  },
  {
    id: 'palette-status',
    migrated: 'status badges (B6)',
    name: 'Palette status',
    where: 'SupportScreen:3309 (deskSource): Call, Mailbox, Slack, App…',
    today: (
      <>
        {[
          ['Call', 'bg-lime-100 text-lime-700'],
          ['Mailbox', 'bg-blue-100 text-blue-700'],
          ['Slack', 'bg-fuchsia-100 text-fuchsia-700'],
        ].map(([label, cls]) => (
          <DashBadge
            key={label}
            variant='secondary'
            className={cn(
              'shrink-0 border-transparent px-1.5 py-0 text-[10px] leading-tight font-medium',
              cls,
            )}
          >
            {label}
          </DashBadge>
        ))}
      </>
    ),
    planned: (
      <>
        {[
          ['Call', 'bg-lime-100 text-lime-700'],
          ['Mailbox', 'bg-blue-100 text-blue-700'],
          ['Slack', 'bg-fuchsia-100 text-fuchsia-700'],
        ].map(([label, cls]) => (
          <Badge
            key={label}
            variant='secondary'
            className={cn('px-1.5 py-0 text-[10px] leading-tight', cls)}
          >
            {label}
          </Badge>
        ))}
      </>
    ),
    mapping: 'moves to tones (decision 4)',
    note: 'Palette classes, not tokens: they stay light in Midnight (the dark: pairs never fire).',
  },
  {
    id: 'status',
    migrated: 'status badges (B6)',
    name: 'Status map',
    where:
      '12 sites: NotionMigration:291, RCASidebar:91/120, ScheduledTab:294, CallsTab:353/369, SeriesTab:179, ClawSettingsScreen:193–201, LocalHarnessSection:95',
    today: (
      <>
        <DashBadge variant='success'>Done</DashBadge>
        <DashBadge variant='primary'>Live</DashBadge>
        <DashBadge variant='destructive'>Failed</DashBadge>
        <DashBadge variant='secondary'>Draft</DashBadge>
      </>
    ),
    planned: (
      <>
        <Badge className='bg-status-success text-white'>Done</Badge>
        <Badge className='bg-status-scheduled text-white'>Live</Badge>
        <Badge className='bg-destructive text-white'>Failed</Badge>
        <Badge variant='secondary'>Draft</Badge>
      </>
    ),
    mapping:
      'wrapper keeps the names: success → bg-status-success text-white, primary → bg-status-scheduled text-white, destructive → bg-destructive text-white',
    note: 'Depends on decisions 1–4 (destructive, success, blue, where tones live).',
  },
  {
    id: 'error-tint',
    migrated: 'status badges (B6), replaced by destructive (B7)',
    name: 'Failed status, error tint',
    where: 'Failed and error status pills moved in B6 to the package `error` tint',
    today: <DashBadge variant='destructive'>Failed</DashBadge>,
    planned: <Badge variant='destructive'>Failed</Badge>,
    mapping: "variant='error' → variant='destructive' (B7)",
    note: 'The committed package has an `error` tint (ea34d05575). B7 removed it from the package; failed statuses use the stock `destructive`, so the error variant is dropped from this page.',
  },
  {
    id: 'connected',
    migrated: 'status badges (B6)',
    name: 'Connected, success with a dot',
    where: 'ClawSettingsScreen:201',
    today: (
      <DashBadge variant='success'>
        <CircleIcon className='fill-white' />
        Connected
      </DashBadge>
    ),
    planned: (
      <Badge className='bg-status-success text-white'>
        <CircleIcon data-icon='inline-start' className='fill-white' />
        Connected
      </Badge>
    ),
    mapping: "tone success + data-icon='inline-start'",
  },
  {
    id: 'sidebar-count',
    migrated: 'unread counts (B2)',
    name: 'Unread count, sidebar',
    where:
      'ChannelItemV2:245, ChatDirectory:1404/1523/1656, SortableSection:115 (shown while the section is collapsed)',
    today: (
      <DashBadge className='h-[18px] bg-sidebar-primary font-mono text-sidebar-primary-foreground'>
        <Count n={12} />
      </DashBadge>
    ),
    planned: (
      <Badge className='h-[18px] bg-sidebar-primary font-mono text-sidebar-primary-foreground'>
        12
      </Badge>
    ),
    mapping: "className='h-[18px] bg-sidebar-primary font-mono' + an accessible name",
    note: 'Colour is open decision B.',
  },
  {
    id: 'palette-count',
    migrated: 'unread counts (B2)',
    name: 'Unread count, ⌘K',
    where:
      'ChannelCommandMenu:325 (success green), ChatDirectory:1319 (success, overridden to sidebar-primary)',
    today: <DashBadge variant='success'>4</DashBadge>,
    planned: <Badge className='bg-status-success text-white'>4</Badge>,
    mapping: 'named for the colour it shows; open decision B',
  },
  {
    id: 'call-count',
    migrated: 'unread counts (B2)',
    name: 'Count on background',
    where: 'CallTriggerModal:155',
    today: <DashBadge className='bg-background text-primary'>3</DashBadge>,
    planned: <Badge className='bg-background text-primary'>3</Badge>,
    mapping: "className='bg-background text-primary'",
  },
  {
    id: 'chip',
    migrated: 'chat dialog chips (B3)',
    name: 'Selected-value chip with remove',
    where: 'ForwardMessageModal:1057, SearchUser:188, Preferences:341, SearchChannel:170',
    today: (
      <DashBadge variant='primary' className='gap-1 pr-1'>
        Priya
        <button type='button' aria-label='Remove Priya' className='rounded-full hover:bg-white/20'>
          <XIcon className='size-3' />
        </button>
      </DashBadge>
    ),
    planned: (
      <Badge className='bg-status-scheduled pr-0.5 text-white'>
        Priya
        <Button
          size='icon-xs'
          variant='ghost'
          aria-label='Remove Priya'
          className='size-4 rounded-full text-white hover:bg-white/20'
        >
          <XIcon />
        </Button>
      </Badge>
    ),
    mapping: 'Badge + @xyne/ui icon Button; keeps aria-label and data-track-* / data-ph-*',
    note: 'Colour is open decision A (active/selected).',
  },
  {
    id: 'clickable',
    migrated: 'chat dialog chips (B3)',
    name: 'Clickable tag',
    where: 'AddChannelForm:1731 (onClick on the span; no keyboard access)',
    today: <DashBadge variant='secondary'>#design ×</DashBadge>,
    planned: (
      <Badge variant='secondary' className='pr-0.5'>
        #design
        <Button
          size='icon-xs'
          variant='ghost'
          aria-label='Remove #design'
          className='size-4 rounded-full'
        >
          <XIcon />
        </Button>
      </Badge>
    ),
    mapping: 'a real remove button that takes over the span’s data-track-*',
  },
];

const DECISIONS: Decision[] = [
  {
    title: '1. Destructive: solid or tinted',
    detail:
      'The plan recommends solid, in the dashboard wrapper. The stock tint reads weakly in Midnight.',
    options: [
      {
        label: 'Solid (today)',
        preview: <Badge className='bg-destructive text-white'>Failed</Badge>,
      },
      { label: 'Stock tint', preview: <Badge variant='destructive'>Failed</Badge> },
    ],
  },
  {
    title: '2. Success colour',
    detail:
      '--status-success is #16a34a in Classic and #4ade80 in Midnight, where white text is weak.',
    options: [
      {
        label: '#57AB02 (today)',
        preview: <Badge className='bg-[#57AB02] text-white'>Done</Badge>,
      },
      {
        label: '--status-success, white text',
        preview: <Badge className='bg-status-success text-white'>Done</Badge>,
      },
      {
        label: '--status-success, dark text',
        preview: <Badge className='bg-status-success text-foreground'>Done</Badge>,
      },
    ],
  },
  {
    title: '3. Blue for status',
    detail:
      'An info tone on --status-scheduled, which is exactly today’s blue-600 in Classic (#60a5fa in Midnight).',
    options: [
      { label: 'blue-600 (today)', preview: <DashBadge variant='primary'>Live</DashBadge> },
      {
        label: 'info tone on --status-scheduled',
        preview: <Badge className='bg-status-scheduled text-white'>Live</Badge>,
      },
    ],
  },
  {
    title: '4. Where tones live',
    options: [
      {
        label: 'Dashboard wrapper first (recommended)',
        note: 'Promote to the package when hand-made pills migrate.',
      },
      {
        label: 'Package variant edit — in the working tree, uncommitted',
        note: 'success (--status-success) and info (--status-scheduled) as tints like destructive; they are in the variant control and the variants grid. A failed status takes the stock destructive (ruled 22 Dec). The committed package still has an `error` tint (ea34d05575); it is being replaced by `destructive` (batch B7, in progress) and is gone from the working tree.',
      },
    ],
  },
  {
    title: '5. A small size',
    detail: 'For the hand-made 16px pills (ReadOnlyBadge, Deactivated, rail counts).',
    options: [
      { label: 'No sm', preview: <Badge variant='secondary'>Read only</Badge> },
      {
        label: 'sm: h-4 px-1.5 text-[10px] (recommended, later)',
        preview: (
          <Badge variant='secondary' className='h-4 px-1.5 text-[10px]'>
            Read only
          </Badge>
        ),
      },
    ],
  },
  {
    title: '6. Height',
    options: [
      {
        label: 'Accept 20px (recommended)',
        preview: (
          <Measured>
            <Badge variant='secondary'>Admin</Badge>
          </Measured>
        ),
      },
      {
        label: 'Pin 22px in the wrapper',
        preview: (
          <Measured>
            <Badge variant='secondary' className='h-[22px]'>
              Admin
            </Badge>
          </Measured>
        ),
      },
    ],
  },
  {
    title: 'A. Selected-value chip colour',
    activeColor: true,
    options: [
      {
        label: 'Blue on --status-scheduled',
        preview: <Badge className='bg-status-scheduled text-white'>Priya</Badge>,
      },
      { label: 'secondary', preview: <Badge variant='secondary'>Priya</Badge> },
      { label: 'default (coral --primary)', preview: <Badge>Priya</Badge> },
      {
        label: 'Whatever ToggleGroup settles on for selected',
        note: 'Not decided yet; the plan’s evidence leans this way.',
      },
    ],
  },
  {
    title: 'B. Unread count colour',
    activeColor: true,
    detail: 'Coral in the sidebar, green in ⌘K today.',
    options: [
      {
        label: 'Unify on --sidebar-primary (--primary outside the sidebar)',
        preview: (
          <>
            <Badge className='h-[18px] bg-sidebar-primary font-mono text-sidebar-primary-foreground'>
              12
            </Badge>
            <Badge className='h-[18px] font-mono'>4</Badge>
          </>
        ),
      },
      {
        label: 'Keep them different; ⌘K green on --status-success',
        preview: (
          <>
            <Badge className='h-[18px] bg-sidebar-primary font-mono text-sidebar-primary-foreground'>
              12
            </Badge>
            <Badge className='h-[18px] bg-status-success font-mono text-white'>4</Badge>
          </>
        ),
      },
    ],
  },
];

const VariantGrid = ({
  s,
  onPick,
}: {
  s: Settings;
  onPick: (v: Variant) => void;
}): ReactElement => (
  <div className='grid grid-cols-2 gap-3 sm:grid-cols-3' data-inspect-root>
    {VARIANTS.map(v => (
      <button
        key={v}
        type='button'
        onClick={() => onPick(v)}
        data-track-category='ComponentsPlayground'
        data-track-name='Pick Badge variant'
        className={cn(
          'flex flex-col items-center gap-2 rounded-lg border border-border p-4 hover:bg-muted/40',
          s.variant === v && 'border-ring',
        )}
      >
        <Measured>
          <StockBadge s={{ ...s, variant: v, render: 'span' }} />
        </Measured>
        <span className='font-mono text-[11px] text-muted-foreground'>{v}</span>
      </button>
    ))}
  </div>
);

export const BadgePlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Badge' tokens={BADGE_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Badge, no Xyne edits yet: <code>h-5</code> (20px), fully rounded, 12px
      medium text, 12px icons (<code>size-3!</code>). It renders a <code>span</code>; the{' '}
      <code>render</code> prop swaps the element (a link gets the <code>[a]:hover</code> fills).
      Today&apos;s dashboard Badge is 22px (no height class: <code>py-0.5</code>, 16px line, 1px
      border), has <code>primary</code> (blue-600) and <code>success</code> (#57AB02) the package
      lacks, and a solid <code>destructive</code>. Its <code>dark:</code> classes never apply in the
      dashboard. Outside ui/Badge the main pill is the AI library <code>Pill</code> (63 uses:
      success, warning, danger and neutral tones; sm 16px, md 20px), which moves when the hand-made
      pills do. Plan: <code>https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Measured>
          <StockBadge s={s} />
        </Measured>
      }
      code={toCode(s)}
      dashboardLabel={`Before · the old ui/Badge, copied (deleted by the migration) variant='${s.dashVariant}'`}
      dashboardPreview={
        <Measured>
          <DashBadge variant={s.dashVariant} className={s.className || undefined}>
            {content(s)}
          </DashBadge>
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <SelectControl
              label='variant'
              value={s.variant}
              options={VARIANTS}
              onChange={v => set('variant', v)}
            />
            <SelectControl
              label='render'
              value={s.render}
              options={RENDERS}
              onChange={v => set('render', v)}
              hint='Base UI render prop: the element the badge draws as'
            />
            <SelectControl
              label='icon'
              value={s.icon}
              options={ICONS}
              onChange={v => set('icon', v)}
              hint="data-icon on the svg tightens that side's padding"
            />
            <TextControl label='children' value={s.label} onChange={v => set('label', v)} />
            <ToggleControl
              label='aria-invalid'
              checked={s.invalid}
              onChange={v => set('invalid', v)}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='h-[22px]'
            />
          </ControlGroup>
          {compare && (
            <ControlGroup title='Dashboard Badge'>
              <SelectControl
                label='variant'
                value={s.dashVariant}
                options={DASH_VARIANTS}
                onChange={v => set('dashVariant', v)}
                hint='the old look; the package success is a tint on --status-success'
              />
            </ControlGroup>
          )}
        </>
      }
      sections={[
        {
          id: 'variants',
          label: 'Variants',
          content: <VariantGrid s={s} onPick={v => set('variant', v)} />,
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
              description='43 former ui/Badge call sites, all moved onto the package Badge through B6 (ui/Badge is deleted); the failed-status pills move from the error tint to destructive in B7. The first column draws the old dashboard Badge (copied, since ui/Badge is deleted) with each site’s classes; the other is the package Badge as the plan maps it.'
            >
              <LooksTable looks={LOOKS} />
            </Block>
          ),
        },
        { id: 'decisions', label: 'Open decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
