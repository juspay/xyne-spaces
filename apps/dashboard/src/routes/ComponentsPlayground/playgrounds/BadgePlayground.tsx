import { ComponentProps, ReactElement, ReactNode, useState } from 'react';
import { Badge } from '@xyne/ui/components/badge';
import { Button } from '@xyne/ui/components/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { StarIcon, XIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Badge playground. The @xyne/ui Badge with every prop (including the success and info tints),
 * and, with "Dashboard usage" on, the look of the old dashboard Badge next to it plus the looks
 * the 46 call sites have now and the rulings behind them
 * (https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG). components/ui/Badge is deleted, so the old
 * look is kept here as a copied "before" (`DashBadge` below).
 */

// The old components/ui/Badge, copied from main: that file was deleted in the Badge migration (B6).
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
    migrated: 'label badges and AI admin (B3–B5)',
    name: 'Neutral label, secondary',
    where:
      '8 sites: BoardConfigCopyScreen:379, BoardRolesConfigScreen:505, AuditTab:189, RequestsTab:791, ScheduledTab:267, AdminTable:40, CallsTab:348, ClawSettingsScreen:198',
    today: <DashBadge variant='secondary'>Admin</DashBadge>,
    planned: <Badge variant='secondary'>Admin</Badge>,
    mapping: "variant='secondary'",
    note: 'No call-site change. 20px instead of 22px.',
  },
  {
    id: 'neutral-outline',
    migrated: 'label badges and AI admin (B3–B5)',
    name: 'Neutral label, outline',
    where:
      '6 sites: DuplicateTicketsBanner:131, KnowledgeTab:181 and :226, PromptVersionHistory:44, SettingsScreen:633 (+ text-muted-foreground), UsageTables:473 (+ capitalize)',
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
    where: '1 site: DatePill:81',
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
    note: 'Ruled 21 Dec, option A.',
  },
  {
    id: 'mono',
    migrated: 'AI admin and library labels (B5)',
    name: 'Mono id, secondary',
    where: '1 site: ScheduledTab:262',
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
    where: '1 site: McpV2:147 ("OAuth")',
    today: (
      <DashBadge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
        OAuth
      </DashBadge>
    ),
    planned: <Badge variant='secondary'>OAuth</Badge>,
    mapping: "variant='secondary'",
    note: 'The 10px override is gone. Ruled 21 Dec: stock 20px, no small size.',
  },
  {
    id: 'palette-status',
    migrated: 'status badges (B6)',
    name: 'Palette status (support source)',
    where: '1 site: SupportScreen:3316 (deskSource): Call, Mailbox, Slack, Social, App…',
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
          <Badge key={label} variant='secondary' className={cn('shrink-0', cls)}>
            {label}
          </Badge>
        ))}
      </>
    ),
    mapping: "variant='secondary' + the palette classes",
    note: 'Ruled 22 Dec: the site keeps its palette classes. They stay light in Midnight.',
  },
  {
    id: 'status',
    migrated: 'status badges (B5–B6)',
    name: 'Status map',
    where:
      '10 sites: NotionMigration:295, ScheduledTab:294, CallsTab:353 and :369, SeriesTab:179, RCASidebar:91 and :120, ClawSettingsScreen:193, PromptVersionHistory:73, KnowledgeTab:196',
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
        <Badge variant='success'>Done</Badge>
        <Badge variant='info'>Live</Badge>
        <Badge variant='destructive'>Failed</Badge>
        <Badge variant='secondary'>Draft</Badge>
      </>
    ),
    mapping: "variant='success' | 'info' | 'destructive' | 'secondary' | 'outline'",
    note: 'Soft tints on the status tokens instead of solid fills. Ruled 21 Dec (option A).',
  },
  {
    id: 'failed',
    migrated: 'status badges (B6), destructive in B7',
    name: 'Failed status, stock destructive',
    where:
      '1 site: ClawSettingsScreen:199 (Invalid key); the failed rows of the status map use it too',
    today: <DashBadge variant='destructive'>Failed</DashBadge>,
    planned: <Badge variant='destructive'>Failed</Badge>,
    mapping: "variant='destructive'",
    note: 'Ruled 22 Dec: the stock tint, no separate error variant.',
  },
  {
    id: 'connected',
    migrated: 'status badges (B6)',
    name: 'Connected, success with a dot',
    where: '2 sites: ClawSettingsScreen:201, LocalHarnessSection:95',
    today: (
      <DashBadge variant='success' className='gap-1'>
        <span className='size-1.5 rounded-full bg-white' />
        Connected
      </DashBadge>
    ),
    planned: (
      <Badge variant='success'>
        <span className='size-1.5 rounded-full bg-current' />
        Connected
      </Badge>
    ),
    mapping: "variant='success' + a bg-current dot",
  },
  {
    id: 'sidebar-count',
    migrated: 'unread counts (B2)',
    name: 'Unread count, sidebar',
    where:
      '7 sites: ChannelItemV2:245, ChatDirectory:1323, :1403, :1522 and :1659, SortableSection:116, SidebarItem:108',
    today: (
      <DashBadge className='h-[18px] border border-sidebar-accent-ring bg-sidebar-primary px-1.5 font-mono text-sidebar-primary-foreground'>
        <Count n={12} />
      </DashBadge>
    ),
    planned: <Badge>12</Badge>,
    mapping: '<Badge>',
    note: 'Same coral; the mono font, 18px height and ring are gone. Ruled 23 Dec (B, option A).',
  },
  {
    id: 'palette-count',
    migrated: 'unread counts (B2)',
    name: 'Unread count, ⌘K',
    where: '1 site: ChannelCommandMenu:325',
    today: (
      <DashBadge variant='success' className='px-1.5 py-0 font-mono text-xs'>
        4
      </DashBadge>
    ),
    planned: <Badge>4</Badge>,
    mapping: '<Badge>',
    note: 'Green became coral like the sidebar. Ruled 23 Dec (B, option A).',
  },
  {
    id: 'call-count',
    migrated: 'unread counts (B2)',
    name: 'Count on a coral button',
    where: '1 site: CallTriggerModal:154',
    today: <DashBadge className='bg-background text-primary'>3</DashBadge>,
    planned: <Badge variant='secondary'>3</Badge>,
    mapping: "variant='secondary'",
    note: 'Ruled 21 Dec: the one count that is not coral.',
  },
  {
    id: 'chip',
    migrated: 'chat dialog chips (B3), info in B8',
    name: 'Selected-value chip with remove',
    where:
      '5 sites: ForwardMessageModal:1057, SearchUser:189, SearchChannel:171, SearchUserGroups:144, Preferences:337',
    today: (
      <DashBadge variant='primary' className='flex items-center gap-1.5 pr-1'>
        <span className='text-xs'>Priya</span>
        <button
          type='button'
          aria-label='Remove Priya'
          className='rounded-full p-0.5 transition-colors'
        >
          <XIcon className='size-3' />
        </button>
      </DashBadge>
    ),
    planned: (
      <Badge variant='info' className='flex items-center gap-1.5 pr-1'>
        <span className='text-xs'>Priya</span>
        <Button size='icon-xs' variant='ghost' aria-label='Remove Priya' className='rounded-full'>
          <XIcon className='size-3' />
        </Button>
      </Badge>
    ),
    mapping: "variant='info' + a package ghost icon Button; keeps aria-label and data-track-*",
    note: 'Ruled 22 Dec ("use info").',
  },
  {
    id: 'clickable',
    migrated: 'chat dialog chips (B3)',
    name: 'Clickable tag',
    where: '1 site: AddChannelForm:1744 (was a span with onClick; no keyboard access)',
    today: (
      <DashBadge
        variant='secondary'
        className='cursor-pointer transition-colors hover:bg-secondary/80'
      >
        design
        <span className='ml-1 text-xs'>×</span>
      </DashBadge>
    ),
    planned: (
      <Badge
        render={props => <button type='button' {...props} />}
        variant='secondary'
        className='cursor-pointer hover:bg-secondary/80'
      >
        design
        <span className='ml-1 text-xs'>×</span>
      </Badge>
    ),
    mapping: "render={<button type='button' />} variant='secondary'",
    note: 'A real button now; the onClick and data-track-* stay on it. Ruled 21 Dec.',
  },
];

/** Every ruling the Badge migration needed. All are decided; none is open. */
const RULINGS: { title: string; ruling: string }[] = [
  {
    title: 'Status colours',
    ruling: 'Option A, ruled 21 Dec: success and info are package tints on the status tokens.',
  },
  { title: 'Destructive', ruling: 'The stock tint, ruled 22 Dec. No separate error variant.' },
  { title: 'Selected-value chip colour', ruling: 'info, ruled 22 Dec ("use info"), done in B8.' },
  {
    title: 'B. Unread count colour',
    ruling: 'Option A, ruled 23 Dec: accept coral everywhere, the ⌘K count included.',
  },
  {
    title: 'Call button count',
    ruling: 'The package secondary, ruled 21 Dec: it sits on a coral button.',
  },
  {
    title: 'Date separator',
    ruling: 'Option A, ruled 21 Dec: outline plus bg-background at the call site.',
  },
  {
    title: 'Support source',
    ruling: 'The site keeps its palette classes, ruled 22 Dec ("they keep their tokens").',
  },
  { title: 'Small sizes and height', ruling: 'Stock 20px, no 16px size, ruled 21 Dec.' },
  {
    title: 'Keyboard on removable tags',
    ruling: 'The AddChannelForm tag becomes a real button, ruled 21 Dec.',
  },
  { title: 'Wrapper', ruling: 'ui/Badge deleted once unused, ruled 21 Dec, done in B6.' },
  {
    title: 'Tint contrast',
    ruling: 'Token values stay as they were before the migration, ruled 23 Dec.',
  },
];

const RulingList = (): ReactElement => (
  <div className='flex flex-col gap-2' data-inspect-root>
    {RULINGS.map(r => (
      <div key={r.title} className='rounded-lg border border-border p-3 text-xs'>
        <span className='font-medium text-foreground'>{r.title}</span>
        <span className='text-muted-foreground'> · {r.ruling}</span>
      </div>
    ))}
  </div>
);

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
      Shadcn base-nova Badge with one Xyne edit: <code>success</code> and <code>info</code> tints on
      the status tokens, like the stock <code>destructive</code> (21 Dec). It is <code>h-5</code>
      (20px), fully rounded, 12px medium text, 12px icons (<code>size-3!</code>). It renders a{' '}
      <code>span</code>; the <code>render</code> prop swaps the element (a link or button gets the{' '}
      <code>[a]:hover</code> fills). The old dashboard Badge was 22px (no height class:{' '}
      <code>py-0.5</code>, 16px line, 1px border) and had a blue-600 <code>primary</code> and a
      #57AB02 <code>success</code> as solid fills; its <code>dark:</code> classes never applied in
      the dashboard. All 46 call sites use the package Badge now. The AI library <code>Pill</code>{' '}
      is a separate component (63 uses) and moves with the hand-made pills. Plan and rulings:{' '}
      <code>https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG</code>.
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
              title='Looks at the 46 call sites'
              description='All 46 sites in 32 files use the package Badge (ui/Badge is deleted). The first column draws the old dashboard Badge, copied from main; the second is what the sites render now.'
            >
              <LooksTable looks={LOOKS} todayLabel='Before' plannedLabel='On @xyne/ui, now' />
            </Block>
          ),
        },
        {
          id: 'decisions',
          label: 'Rulings',
          content: (
            <Block title='Decisions' description='All decided; nothing is open.'>
              <RulingList />
            </Block>
          ),
        },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
