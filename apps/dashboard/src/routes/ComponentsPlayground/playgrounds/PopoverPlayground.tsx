import { ReactElement, ReactNode, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@xyne/ui/components/popover';
import { Popover as DashPopover } from '@/components/ui/Popover';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Readout, usePopupReadout } from './popupReadout';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Popover playground. Stock @xyne/ui Popover (Base UI) pinned open by default so its size, corner
 * and padding can be read. With "Dashboard usage" on, today's ui/Popover (Radix) is pinned beside
 * it with the same content. The wrapper that keeps today's look (decision P6, ruled by parent) is on by
 * by default here
 * (https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1).
 */

const SIDES = ['top', 'bottom', 'left', 'right', 'inline-start', 'inline-end'] as const;
type Side = (typeof SIDES)[number];
const ALIGNS = ['center', 'start', 'end'] as const;
type Align = (typeof ALIGNS)[number];
const CONTENTS = ['text', 'form', 'list'] as const;
type Content = (typeof CONTENTS)[number];

interface Settings {
  content: Content;
  title: string;
  description: string;
  pinned: boolean;
  side: Side;
  align: Align;
  sideOffset: string;
  alignOffset: string;
  className: string;
  todayLook: boolean;
}

const DEFAULTS: Settings = {
  content: 'text',
  title: 'Dimensions',
  description: 'Set the dimensions for the layer.',
  pinned: true,
  side: 'bottom',
  align: 'center',
  sideOffset: '4',
  alignOffset: '0',
  className: '',
  todayLook: true,
};

// P6 (ruled by parent): the dashboard wrapper's classes that keep today's popover look
const TODAY_LOOK = 'w-fit rounded-md border p-4 shadow-md ring-0';

const num = (v: string): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const noop = (): void => undefined;
const physical = (s: Side): 'top' | 'bottom' | 'left' | 'right' =>
  s === 'inline-start' ? 'left' : s === 'inline-end' ? 'right' : s;

const toCode = (s: Settings): string => {
  const cls = cn(s.todayLook && TODAY_LOOK, s.className);
  const props = [
    s.side !== 'bottom' && `side='${s.side}'`,
    s.align !== 'center' && `align='${s.align}'`,
    s.sideOffset !== '4' && `sideOffset={${num(s.sideOffset)}}`,
    s.alignOffset !== '0' && `alignOffset={${num(s.alignOffset)}}`,
    cls && `className='${cls}'`,
  ].filter(Boolean);
  return [
    "import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@xyne/ui/components/popover';",
    '',
    '<Popover>',
    '  <PopoverTrigger>Open</PopoverTrigger>',
    `  <PopoverContent${props.length ? ' ' + props.join(' ') : ''}>`,
    '    <PopoverHeader>',
    `      <PopoverTitle>${s.title}</PopoverTitle>`,
    s.description ? `      <PopoverDescription>${s.description}</PopoverDescription>` : '',
    '    </PopoverHeader>',
    '  </PopoverContent>',
    '</Popover>',
  ]
    .filter(l => l !== '')
    .join('\n');
};

// ---- Content ------------------------------------------------------------------------------------

const ITEMS = ['Rename', 'Duplicate', 'Move to…'] as const;

const FormBody = (): ReactElement => (
  <div className='flex flex-col gap-2'>
    <input
      defaultValue='100%'
      aria-label='Width'
      data-track-category='ComponentsPlayground'
      data-track-name='Popover width input'
      className='h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm outline-hidden'
    />
    <input
      defaultValue='25px'
      aria-label='Height'
      data-track-category='ComponentsPlayground'
      data-track-name='Popover height input'
      className='h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm outline-hidden'
    />
  </div>
);

const ListBody = (): ReactElement => (
  <ul className='flex flex-col text-sm'>
    {ITEMS.map(i => (
      <li key={i} className='rounded-md px-2 py-1.5 hover:bg-accent'>
        {i}
      </li>
    ))}
  </ul>
);

/** The same content for both columns; the stock side uses the package header parts. */
const Inner = ({ s, stock }: { s: Settings; stock: boolean }): ReactNode => (
  <>
    {stock ? (
      <PopoverHeader>
        <PopoverTitle>{s.title}</PopoverTitle>
        {s.description && <PopoverDescription>{s.description}</PopoverDescription>}
      </PopoverHeader>
    ) : (
      <div className='mb-2 flex flex-col gap-0.5 text-sm'>
        <div className='font-medium'>{s.title}</div>
        {s.description && <div className='text-muted-foreground'>{s.description}</div>}
      </div>
    )}
    {s.content === 'form' && <FormBody />}
    {s.content === 'list' && <ListBody />}
  </>
);

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Popover reads (packages/xyne-ui/src/components/popover/index.tsx). */
export const POPOVER_TOKENS: readonly TokenUse[] = [
  { token: 'popover', uses: ['panel fill'] },
  { token: 'popover-foreground', uses: ['panel text'] },
  { token: 'foreground', uses: ['edge (ring at 10%)'] },
  { token: 'muted-foreground', uses: ['description text'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const sample = (stock: boolean, className?: string): ReactElement => (
  <div
    className={cn(
      stock
        ? 'flex w-72 flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10'
        : 'w-72 rounded-md border bg-popover p-4 text-sm text-popover-foreground shadow-md',
      className,
    )}
  >
    <div className='flex flex-col gap-0.5'>
      <div className='font-medium'>Dimensions</div>
      <div className='text-muted-foreground'>Set the dimensions for the layer.</div>
    </div>
    <FormBody />
  </div>
);

const LOOKS: Look[] = [
  {
    id: 'default',
    name: 'Default popover',
    where:
      '96 sites through ui/Popover (88 files), 222 through Radix Popover directly; 53 are real popovers',
    today: sample(false),
    planned: sample(true),
    mapping: '<Popover><PopoverTrigger/><PopoverContent/></Popover>',
    note: 'Measured in the plan: today 288 × 122, radius 6, padding 16, 1px border; stock 288 × 104, radius 8, padding 10, ring.',
  },
  {
    id: 'wrapper',
    name: 'Stock with today’s classes',
    where: 'The wrapper (P6, ruled by parent): p-4 rounded-md border shadow-md, w-fit, z-60',
    today: sample(false),
    planned: sample(true, 'w-fit rounded-md border p-4 shadow-md ring-0'),
    mapping: "className='w-fit rounded-md border p-4 shadow-md'",
    note: 'Ruled by parent; lands with the Popover migration.',
  },
  {
    id: 'flush',
    name: 'Flush list (p-0)',
    where:
      'Popovers that draw their own padding: pickers, menus on a popover (p-0, w-56 to w-[512px])',
    today: sample(false, 'w-56 p-0'),
    planned: sample(true, 'w-56 p-0'),
    mapping: "className='w-56 p-0'",
    note: 'Sites already set their own className, so the wrapper keeps them as they are.',
  },
];

const DECISIONS: Decision[] = [
  {
    title: 'P1 · Popover joins the package — applied',
    options: [{ label: 'Stock base-nova Popover on Base UI, unedited' }],
  },
  {
    title: 'P3 · Combobox, DropdownMenu, HoverCard stay out — applied',
    options: [{ label: 'They keep their wrappers and get their own waves' }],
  },
  {
    title: 'P6 · Today’s popover look in the wrapper — applied (ruled by parent)',
    detail:
      'On by default in the settings: stock takes the wrapper classes. Turn it off to see the bare package look.',
    options: [
      {
        label:
          'Package stays stock; the wrapper keeps p-4 rounded-md border shadow-md, z-60, w-fit',
      },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const PopoverPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const stockRead = usePopupReadout('[data-slot=popover-content]:not([data-state])');
  const todayRead = usePopupReadout('[data-slot=popover-content][data-state]');
  const cls = cn(s.todayLook && TODAY_LOOK, s.className);

  const tokens = <TokensTable component='Popover' tokens={POPOVER_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Popover on Base UI: a <code>bg-popover</code> panel, 288px wide,{' '}
      <code>rounded-lg</code>, <code>p-2.5</code>, <code>shadow-md</code> and a{' '}
      <code>ring-foreground/10</code> edge, with the Positioner fixed at <code>isolate z-50</code>{' '}
      and a 4px <code>sideOffset</code>. It reads only tokens, so there is no <code>--theme()</code>{' '}
      edit. Today’s ui/Popover (Radix) draws a 1px border, <code>rounded-md</code>, <code>p-4</code>
      , <code>w-fit</code> and <code>z-60</code>. Plan:{' '}
      <code>https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex min-h-[260px] flex-col items-center gap-4 py-4'>
          <Popover {...(s.pinned ? { open: true } : {})}>
            <PopoverTrigger
              render={<Button variant='outline' />}
              data-track-category='ComponentsPlayground'
              data-track-name='Open stock Popover'
            >
              Open popover
            </PopoverTrigger>
            <PopoverContent
              side={s.side}
              align={s.align}
              sideOffset={num(s.sideOffset)}
              alignOffset={num(s.alignOffset)}
              className={cls}
            >
              <Inner s={s} stock />
            </PopoverContent>
          </Popover>
          <div className='mt-40'>
            <Readout value={stockRead} />
          </div>
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · @/components/ui/Popover (Radix), same content'
      dashboardPreview={
        <div className='flex min-h-[260px] flex-col items-center gap-4 py-4'>
          <DashPopover
            trigger={
              <Button
                variant='outline'
                data-track-category='ComponentsPlayground'
                data-track-name='Open dashboard Popover'
              >
                Open popover
              </Button>
            }
            side={physical(s.side)}
            align={s.align}
            {...(s.pinned ? { open: true, onOpenChange: noop } : {})}
            modal={false}
            className={s.className}
          >
            <Inner s={s} stock={false} />
          </DashPopover>
          <div className='mt-40'>
            <Readout value={todayRead} />
          </div>
        </div>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Content'>
            <SelectControl
              label='body'
              value={s.content}
              options={CONTENTS}
              onChange={v => set('content', v)}
            />
            <TextControl label='PopoverTitle' value={s.title} onChange={v => set('title', v)} />
            <TextControl
              label='PopoverDescription'
              value={s.description}
              onChange={v => set('description', v)}
            />
            <ToggleControl
              label='pinned open (open)'
              checked={s.pinned}
              onChange={v => set('pinned', v)}
              hint='Off: opens on click'
            />
          </ControlGroup>
          <ControlGroup title='PopoverContent props'>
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
              placeholder='w-56 p-0'
            />
          </ControlGroup>
          <ControlGroup title='Ruled by parent'>
            <ToggleControl
              label='today’s look (P6, ruled by parent)'
              checked={s.todayLook}
              onChange={v => set('todayLook', v)}
              hint='Adds the wrapper classes: w-fit rounded-md border p-4 shadow-md'
            />
          </ControlGroup>
        </>
      }
      sections={[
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
              description='Three popover looks. Today’s column draws the ui/Popover classes; the stock column draws the package’s. The wrapper that keeps today’s look (P6, ruled by parent) has not landed; the “today’s look” toggle shows it on stock.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Popover' />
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
