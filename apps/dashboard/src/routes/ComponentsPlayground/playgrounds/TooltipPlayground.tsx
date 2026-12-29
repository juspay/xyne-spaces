import { ReactElement, ReactNode, RefObject, useEffect, useRef, useState } from 'react';
import { Archive } from 'lucide-react';
import { Kbd } from '@xyne/ui/components/kbd';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@xyne/ui/components/tooltip';
import { ShortcutHint } from '@/components/ui/ShortcutHint';
import { Tooltip as DashTooltip, TruncatedTooltip } from '@/components/ui/Tooltip';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Tooltip playground. Stock @xyne/ui Tooltip (Base UI) with a control for every prop, pinned open
 * by default so its gap, size and arrow can be read. With "Dashboard usage" on, the dashboard
 * Tooltip (now on the package) is pinned beside it with the same text, and the sections show the plan's ten looks as
 * live hover targets (https://claude.ai/artifact/7MND6ynYQ222F6vdthM3HC).
 */

const SIDES = ['top', 'bottom', 'left', 'right', 'inline-start', 'inline-end'] as const;
type Side = (typeof SIDES)[number];
const ALIGNS = ['center', 'start', 'end'] as const;
type Align = (typeof ALIGNS)[number];
const TRIGGERS = ['icon button', 'text button'] as const;
type TriggerKind = (typeof TRIGGERS)[number];

interface Settings {
  text: string;
  pinned: boolean;
  side: Side;
  align: Align;
  sideOffset: string;
  alignOffset: string;
  delay: string;
  trigger: TriggerKind;
  className: string;
  kbd: boolean;
  noCap: boolean;
}

const DEFAULTS: Settings = {
  text: 'Archive conversation',
  pinned: true,
  side: 'top',
  align: 'center',
  sideOffset: '4',
  alignOffset: '0',
  delay: '0',
  trigger: 'icon button',
  className: '',
  kbd: false,
  noCap: true,
};

const num = (v: string): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const noop = (): void => undefined;

/** Reads the gap between a trigger and its open popup, and the popup's size. */
const useGap = (trigger: RefObject<HTMLElement | null>, popupSelector: string): string | null => {
  const [m, setM] = useState<string | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const p = document.querySelector<HTMLElement>(popupSelector);
      const t = trigger.current;
      if (!p || !t) return setM(null);
      const a = p.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      const gap = Math.max(b.top - a.bottom, a.top - b.bottom, b.left - a.right, a.left - b.right);
      setM(`${px(gap)} gap · ${px(a.width)} × ${px(a.height)}`);
    }, 300);
    return (): void => clearInterval(id);
  }, [trigger, popupSelector]);
  return m;
};

const Readout = ({ value }: { value: string | null }): ReactElement => (
  <span className='font-mono text-[11px] text-muted-foreground'>
    {value ?? 'hover the trigger, or pin it open'}
  </span>
);

const IconTrigger = ({ label }: { label: string }): ReactElement => (
  <span className='flex size-8 items-center justify-center rounded-md border border-border bg-background text-foreground'>
    <Archive className='size-4' aria-hidden />
    <span className='sr-only'>{label}</span>
  </span>
);

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Tooltip reads (packages/xyne-ui/src/components/tooltip/index.tsx). */
export const TOOLTIP_TOKENS: readonly TokenUse[] = [
  { token: 'foreground', uses: ['popup fill', 'arrow'] },
  { token: 'background', uses: ['popup text'] },
  {
    token: 'popover',
    uses: [],
    dormant:
      'today’s reaction chip tooltip (bg-popover + border), D7 → hover card; the StatusIndicator card now uses the stock look',
  },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const Hover = ({ label = 'Hover' }: { label?: string }): ReactElement => (
  <span className='rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground'>
    {label}
  </span>
);

const stock = (
  content: ReactNode,
  trigger: ReactNode = <Hover />,
  className?: string,
): ReactElement => (
  <Tooltip>
    <TooltipTrigger className='inline-flex rounded-md'>{trigger}</TooltipTrigger>
    <TooltipContent className={className}>{content}</TooltipContent>
  </Tooltip>
);

const today = (
  content: ReactNode,
  trigger: ReactNode = <Hover />,
  extra: { className?: string; showArrow?: boolean } = {},
): ReactElement => (
  <DashTooltip content={content} {...extra}>
    <button type='button' className='inline-flex rounded-md'>
      {trigger}
    </button>
  </DashTooltip>
);

const RICH = (
  <span className='flex flex-col gap-1'>
    <span className='font-medium'>Notion migration</span>
    <span className='opacity-80'>42 pages · 3 databases · last run 2h ago</span>
  </span>
);
const LONG =
  'Calls scheduled outside working hours are sent as tentative so attendees can decline without a conflict.';

const LOOKS: readonly Look[] = [
  {
    id: 'plain',
    name: 'Plain label',
    where: '177 sites · literal strings on icon buttons',
    today: today('Archive', <IconTrigger label='Archive' />),
    planned: stock('Archive', <IconTrigger label='Archive' />),
    mapping:
      "<Tooltip content='Archive'> → wrapper on Tooltip / TooltipTrigger render / TooltipContent",
    note: 'Gap to the trigger is the stock 4px, today and in the package (tip1 = A, replacing D2).',
  },
  {
    id: 'dynamic',
    name: 'Dynamic text',
    where: '156 sites · names, dates, states',
    today: today('Last edited by Priya Shah · 2h ago'),
    planned: stock('Last edited by Priya Shah · 2h ago'),
    mapping: 'same wrapper, content={…}',
  },
  {
    id: 'shortcut',
    name: 'Label + shortcut',
    where: '21 sites · ShortcutTooltip / ShortcutHint, ⌘K as 60%-opacity text today',
    today: today(
      <span className='flex items-center gap-2'>
        Search <ShortcutHint keys='mod+k' />
      </span>,
    ),
    planned: stock(
      <>
        Search <Kbd>⌘K</Kbd>
      </>,
    ),
    mapping: 'ShortcutTooltip → TooltipContent with a <Kbd> (restyles inside tooltip-content)',
    note: 'Ghost Kbd keeps it 27px (D3, ruled).',
  },
  {
    id: 'truncated',
    name: 'Truncation reveal',
    where: '18 sites · TruncatedTooltip, 500ms, only when clipped',
    today: (
      <TruncatedTooltip content='Quarterly roadmap review with the platform team'>
        <button type='button' className='block max-w-32 truncate text-left text-xs text-foreground'>
          Quarterly roadmap review with the platform team
        </button>
      </TruncatedTooltip>
    ),
    planned: (
      <Tooltip>
        <TooltipTrigger
          delay={500}
          className='block max-w-32 truncate text-left text-xs text-foreground'
        >
          Quarterly roadmap review with the platform team
        </TooltipTrigger>
        <TooltipContent>Quarterly roadmap review with the platform team</TooltipContent>
      </Tooltip>
    ),
    mapping: 'TruncatedTooltip keeps its clip check and opens a stock Tooltip (delay 500)',
    note: 'The planned column here always opens; the wrapper only opens when clipped.',
  },
  {
    id: 'capped',
    name: 'Width-capped, wraps',
    where: '14 sites · own max-w-*, e.g. ScheduleCallModal max-w-60',
    today: today(LONG, undefined, { className: 'max-w-60' }),
    planned: stock(LONG, undefined, 'max-w-60'),
    mapping: "className='max-w-60' stays",
    note: 'Without a cap, stock wraps at 320px (max-w-xs) where today never wraps (D5, ruled: the wrapper passes max-w-none).',
  },
  {
    id: 'rich',
    name: 'Rich content',
    where:
      '11 sites · JSX, flex-col (AIFeaturesTab, NotionMigration, OverviewTab, CalendarWeekView)',
    today: today(RICH),
    planned: stock(RICH),
    mapping:
      'content as JSX; stock Popup is inline-flex items-center, so the flex-col child keeps its own layout',
  },
  {
    id: 'menu-trigger',
    name: 'Wraps a menu or popover trigger',
    where: '8 sites · DropdownMenuTrigger / Popover.Trigger as the child',
    today: today('More actions', <Hover label='⋯ menu trigger' />),
    planned: stock('More actions', <Hover label='⋯ menu trigger' />),
    mapping:
      'TooltipTrigger render={<DropdownMenuTrigger …/>} (Base UI composition instead of asChild)',
  },
  {
    id: 'compact',
    name: 'Compact custom size',
    where: '5 sites · text-[10px] / text-[11px]: CanvasTab ×4, AgentDetailHeaderV2',
    today: today('Shared canvas', undefined, { className: 'px-2 py-1 text-[11px]' }),
    planned: stock('Shared canvas', undefined, 'px-2 py-1 text-[11px]'),
    mapping: "className='px-2 py-1 text-[11px]' stays",
  },
  {
    id: 'popover',
    name: 'Popover-coloured',
    where:
      '1 site · MessageBubble.tsx:1953 reaction chip (the StatusIndicator card moved to the stock look)',
    today: today('👍 Priya, Alex and 3 others', <Hover label='👍 5' />, {
      className: 'border border-border bg-popover text-popover-foreground shadow-md',
      showArrow: false,
    }),
    planned: <span className='text-muted-foreground'>→ PreviewCard (D7)</span>,
    mapping: 'not a tooltip: PreviewCard',
  },
  {
    id: 'cmdk',
    name: 'Hand-rolled group-hover hints',
    where: '2 sites · ChannelCommandMenu',
    today: (
      <span className='group relative inline-flex'>
        <Hover label='Hover row' />
        <span className='pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-[11px] whitespace-nowrap text-background opacity-0 group-hover:opacity-100'>
          Open in new tab
        </span>
      </span>
    ),
    planned: stock('Open in new tab', <Hover label='Hover row' />),
    mapping: 'group-hover span → stock Tooltip',
  },
];

// ---- Decisions ----------------------------------------------------------------------------------

/** The hub's rulings (decisions/tooltip-D1..D8 and tip1), chosen option only; everything is committed. */
const RULED_DECISIONS: readonly Decision[] = [
  {
    title:
      'D1 · Positioner z-index and arrow props — ruled, done (5ae085344c, trimmed in 79ee8086a0)',
    detail:
      'TooltipContent takes positionerClassName and showArrow, every default shadcn’s; the dashboard wrapper passes z-60. Both are temporary: they go once the dashboard’s popups are on Base UI and the reaction chip is a hover card. collisionPadding, collisionAvoidance and arrowClassName were removed (79ee8086a0): no site needed them.',
    options: [{ label: 'A documented package edit exposing the Positioner props' }],
  },
  {
    title: 'tip1 (replaces D2) · Gap to the trigger — ruled A',
    detail:
      'D2 first kept the old ≈10px; tip1 ruled the package’s stock 4px everywhere (79ee8086a0).',
    options: [
      {
        label:
          'A · Stock 4px everywhere: the wrapper adds a site’s sideOffset to it (STOCK_GAP), StatusIndicator included',
      },
    ],
  },
  {
    title: 'D3 · Shortcut keys in tooltips — ruled',
    options: [
      {
        label: 'Kbd ghost: 60% text, no chip (27px)',
        preview: (
          <span className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'>
            Search <ShortcutHint keys='mod+k' />
          </span>
        ),
      },
    ],
  },
  {
    title: 'D4 · Escape inside dialogs — ruled',
    options: [
      {
        label:
          'A guard (overlayGuard.ts and a keydown handler in the Tooltip wrapper): Escape closes only the tooltip first, as before',
      },
    ],
  },
  {
    title: 'D5 · 320px cap — ruled',
    options: [
      {
        label:
          'The wrapper passes max-w-none and text-balance; sites with their own max-w-* keep it',
      },
    ],
  },
  {
    title: 'D6 · Native title= attributes — ruled',
    options: [
      {
        label:
          'Delete only the 7 titles that duplicate a Tooltip; the other title waves are listed separately',
      },
    ],
  },
  {
    title: 'D7 · Reaction chip — ruled; status card moved onto the stock look (a1fb4079d3)',
    options: [
      {
        label:
          'Reaction chip stays on the tooltip wrapper (showArrow={false}); hover card later. The StatusIndicator card is no longer raw Radix: it uses ui/Tooltip with side right, stock 4px gap, centred on the emoji, expiry line at 70%.',
      },
    ],
  },
  {
    title: 'tip2 · Avatar status tooltip onto ui/Tooltip — ruled (a1fb4079d3)',
    detail: 'The last Radix Tooltip. QA clear; the parent ruled it done.',
    options: [
      {
        label:
          'Package bubble, align centre (the arrow points at the emoji), stock 4px gap, expiry line at opacity-70',
      },
    ],
  },
  {
    title: 'D8 · Info icons — ruled',
    options: [{ label: 'Stay hover tooltips; Popover wave later' }],
  },
];

/** Every Tooltip decision is ruled and has a single chosen option, so the picked label is that option. */
export const DECISIONS: readonly Decision[] = RULED_DECISIONS.map(d => ({
  ...d,
  state: 'ruled' as const,
  picked: d.options[0]?.label,
}));

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const content = [
    s.side !== 'top' && `side='${s.side}'`,
    s.align !== 'center' && `align='${s.align}'`,
    s.sideOffset !== '4' && `sideOffset={${num(s.sideOffset)}}`,
    s.alignOffset !== '0' && `alignOffset={${num(s.alignOffset)}}`,
    cn(s.noCap && 'max-w-none', s.className) &&
      `className='${cn(s.noCap && 'max-w-none', s.className)}'`,
  ].filter(Boolean);
  return [
    "import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@xyne/ui/components/tooltip';",
    ...(s.kbd ? ["import { Kbd } from '@xyne/ui/components/kbd';"] : []),
    '',
    `<TooltipProvider${s.delay !== '0' ? ` delay={${num(s.delay)}}` : ''}>`,
    `  <Tooltip${s.pinned ? ' open' : ''}>`,
    "    <TooltipTrigger render={<Button variant='ghost' size='icon' />}>…</TooltipTrigger>",
    `    <TooltipContent${content.length ? ` ${content.join(' ')}` : ''}>`,
    `      ${s.text}${s.kbd ? ' <Kbd>⌘E</Kbd>' : ''}`,
    '    </TooltipContent>',
    '  </Tooltip>',
    '</TooltipProvider>',
  ].join('\n');
};

export const TooltipPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const stockTrigger = useRef<HTMLButtonElement>(null);
  const todayTrigger = useRef<HTMLButtonElement>(null);
  const stockGap = useGap(stockTrigger, '[data-pg-tip=stock]');
  const todayGap = useGap(todayTrigger, '.pg-today-tip');

  const triggerNode =
    s.trigger === 'icon button' ? <IconTrigger label={s.text} /> : <Hover label='Hover me' />;
  const physicalSide =
    s.side === 'inline-start' ? 'left' : s.side === 'inline-end' ? 'right' : s.side;

  const tokens = <TokensTable component='Tooltip' tokens={TOOLTIP_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Tooltip on Base UI: a <code>foreground</code> popup with{' '}
      <code>background</code> text, 12px type, <code>px-3 py-1.5</code>, a rotated-square arrow,
      fade + zoom motion, <code>max-w-xs</code>, 4px <code>sideOffset</code>, and the Positioner
      fixed at <code>isolate z-50</code>. Kbd children get <code>pr-1.5</code> and restyle on the
      dark fill. The old Radix Tooltip matched the colours, radius, padding, type, arrow and motion;
      it sat ≈10px from the trigger, had no width cap (<code>text-balance</code>) and was{' '}
      <code>z-60</code>. The dashboard wrapper now draws the package Tooltip with the stock 4px gap.
      416 live sites. Plan: <code>https://claude.ai/artifact/7MND6ynYQ222F6vdthM3HC</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex flex-col items-center gap-10 py-10'>
          <TooltipProvider delay={num(s.delay)}>
            <Tooltip {...(s.pinned ? { open: true } : {})}>
              <TooltipTrigger ref={stockTrigger} className='inline-flex rounded-md'>
                {triggerNode}
              </TooltipTrigger>
              <TooltipContent
                data-pg-tip='stock'
                side={s.side}
                align={s.align}
                sideOffset={num(s.sideOffset)}
                alignOffset={num(s.alignOffset)}
                className={cn(s.noCap && 'max-w-none', s.className)}
              >
                {s.text}
                {s.kbd && <Kbd>⌘E</Kbd>}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <Readout value={stockGap} />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard · @/components/ui/Tooltip, now on the package Tooltip (Radix gone)'
      dashboardPreview={
        <div className='flex flex-col items-center gap-10 py-10'>
          <DashTooltip
            content={
              s.kbd ? (
                <span className='flex items-center gap-2'>
                  {s.text} <ShortcutHint keys='mod+e' />
                </span>
              ) : (
                s.text
              )
            }
            side={physicalSide}
            align={s.align}
            className={cn('pg-today-tip', s.className)}
            {...(s.pinned ? { open: true, onOpenChange: noop } : {})}
          >
            <button type='button' ref={todayTrigger} className='inline-flex rounded-md'>
              {triggerNode}
            </button>
          </DashTooltip>
          <Readout value={todayGap} />
        </div>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Content'>
            <TextControl label='children' value={s.text} onChange={v => set('text', v)} />
            <SelectControl
              label='trigger'
              value={s.trigger}
              options={TRIGGERS}
              onChange={v => set('trigger', v)}
            />
            <ToggleControl
              label='pinned open (open)'
              checked={s.pinned}
              onChange={v => set('pinned', v)}
              hint='Off: opens on hover and focus'
            />
          </ControlGroup>
          <ControlGroup title='TooltipContent props'>
            <SelectControl
              label='side'
              value={s.side}
              options={SIDES}
              onChange={v => set('side', v)}
            />
            <SelectControl
              label='align'
              value={s.align}
              options={ALIGNS}
              onChange={v => set('align', v)}
            />
            <TextControl
              label='sideOffset'
              value={s.sideOffset}
              onChange={v => set('sideOffset', v)}
              mono
            />
            <TextControl
              label='alignOffset'
              value={s.alignOffset}
              onChange={v => set('alignOffset', v)}
              mono
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='max-w-60'
            />
          </ControlGroup>
          <ControlGroup title='TooltipProvider'>
            <SelectControl
              label='delay (ms)'
              value={s.delay}
              options={['0', '300', '500', '700'] as const}
              onChange={v => set('delay', v)}
            />
          </ControlGroup>
          <ControlGroup title='Wrapper options (ruled)'>
            <ToggleControl
              label='no 320px cap (D5)'
              checked={s.noCap}
              onChange={v => set('noCap', v)}
              hint='max-w-none, the ruling'
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'sides',
          label: 'Sides',
          content: (
            <TooltipProvider delay={0}>
              <div
                className='grid grid-cols-2 gap-x-6 gap-y-16 py-12 sm:grid-cols-3'
                data-inspect-root
              >
                {SIDES.map(side => (
                  <div key={side} className='flex justify-center'>
                    <Tooltip open>
                      <TooltipTrigger className='inline-flex rounded-md'>
                        <Hover label={side} />
                      </TooltipTrigger>
                      <TooltipContent side={side}>{side}</TooltipContent>
                    </Tooltip>
                  </div>
                ))}
              </div>
            </TooltipProvider>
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
              description='416 live sites in ten looks. Hover each trigger: today’s column is the dashboard Tooltip (or the site’s own classes), the planned column is the stock Tooltip with the same content and className.'
            >
              <TooltipProvider delay={0}>
                <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Tooltip' />
              </TooltipProvider>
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
