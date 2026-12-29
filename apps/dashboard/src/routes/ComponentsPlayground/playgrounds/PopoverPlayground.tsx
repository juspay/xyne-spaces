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
 * Popover playground. @xyne/ui Popover (Base UI) as the package has it now: a
 * content-sized card, 6px corners, a border, p-4, shadow-md and no ring. It is pinned open by default
 * so its size, corner and padding can be read. With "Dashboard usage" on, the real ui/Popover (a
 * logic-only wrapper over the package) is pinned beside it with the same content. `positionerClassName`
 * is a temporary prop that lifts the Positioner for hosts above z-50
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
  positionerClassName: string;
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
  positionerClassName: '',
};

const num = (v: string): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const noop = (): void => undefined;
const physical = (s: Side): 'top' | 'bottom' | 'left' | 'right' =>
  s === 'inline-start' ? 'left' : s === 'inline-end' ? 'right' : s;

const toCode = (s: Settings): string => {
  const props = [
    s.side !== 'bottom' && `side='${s.side}'`,
    s.align !== 'center' && `align='${s.align}'`,
    s.sideOffset !== '4' && `sideOffset={${num(s.sideOffset)}}`,
    s.alignOffset !== '0' && `alignOffset={${num(s.alignOffset)}}`,
    s.className && `className='${s.className}'`,
    s.positionerClassName && `positionerClassName='${s.positionerClassName}'`,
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
  { token: 'border', uses: ['edge (1px border)'] },
  { token: 'muted-foreground', uses: ['description text'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const sample = (className?: string): ReactElement => (
  <div
    className={cn(
      'w-fit rounded-md border bg-popover p-4 text-sm text-popover-foreground shadow-md',
      className,
    )}
  >
    <div className='flex flex-col gap-0.5'>
      <div className='font-medium'>Dimensions</div>
      <div className='text-muted-foreground'>Set the dimensions for the layer.</div>
    </div>
    <div className='mt-2'>
      <FormBody />
    </div>
  </div>
);

const LOOKS: Look[] = [
  {
    id: 'default',
    name: 'Default popover',
    migrated: 'Popover wave',
    where: '125 files: 86 through ui/Popover and 42 through PopoverParts; no Radix Popover is left',
    today: sample(),
    planned: sample(),
    mapping: '<Popover trigger={…}>…</Popover> (ui/Popover over the package)',
    note: 'The card is the package’s now: content-sized, 6px corners, 1px border, p-4, shadow-md, no ring. Drawn from the same classes; open the pinned popovers above for the real ones.',
  },
  {
    id: 'flush',
    name: 'Flush list (p-0)',
    migrated: 'Popover wave',
    where:
      'Popovers that draw their own padding: pickers, menus on a popover (p-0, w-56 to w-[512px])',
    today: sample('w-56 p-0'),
    planned: sample('w-56 p-0'),
    mapping: "className='w-56 p-0'",
    note: 'Layout only: sites keep their own width and padding through className.',
  },
  {
    id: 'above',
    name: 'Host above z-50',
    migrated: 'Popover wave',
    where: 'Popovers opened from layers above z-50 (dialogs, sheets)',
    today: <span className='text-xs text-muted-foreground'>No visual difference</span>,
    planned: <span className='text-xs text-muted-foreground'>{'positionerClassName="z-80"'}</span>,
    mapping: 'positionerClassName="z-80" (temporary, per site)',
    note: 'Temporary: lifts the Positioner, since the popup’s own z cannot. Removed in the same wave as Tooltip’s positionerClassName and showArrow.',
  },
];

export const DECISIONS: Decision[] = [
  {
    title: 'Migration state at 28 Dec — done',
    detail:
      'ui/Popover is on the package (b55e5c0280) and the direct-Radix popovers moved too (4986dccd5c). Focus stays on a clicked field after a popover closes and popovers size from the Base UI variables (d404c94b30). Tab keeps moving past a search field whose popover list never takes focus (03c21ff8f9). HandoffPopoverContent and @radix-ui/react-popover are removed (cba0179148).',
    options: [{ label: 'Both columns of the looks table now draw the same package classes' }],
  },
  {
    title: 'P1 · Popover joins the package — applied',
    detail:
      'The dashboard Popover is the stock base-nova Popover on Base UI; ui/Popover and PopoverParts sit on it.',
    options: [{ label: 'Stock base-nova Popover on Base UI, unedited' }],
  },
  {
    title: 'P11 · Positioning props — ruled (a), 18 Dec',
    detail:
      'PopoverContent and SelectContent take Base UI’s own optional props, flat and with the same names: anchor, collisionPadding, collisionAvoidance, collisionBoundary, sticky, arrowPadding, positionMethod, disableAnchorTracking, and container (Portal). Unset means Base UI’s default.',
    options: [{ label: 'Done in the package, committed' }],
  },
  {
    title: 'P3 · Combobox, DropdownMenu, HoverCard stay out — applied',
    detail:
      'Those three keep their own wrappers and get their own waves; Radix popper markers stay in the overlay guards for them.',
    options: [{ label: 'They keep their wrappers and get their own waves' }],
  },
  {
    title: 'P6 · Today’s popover look is the package’s — applied',
    detail:
      'The package card is content-sized (w-fit) with 6px corners (rounded-md), a 1px border, p-4, shadow-md and no ring. ui/Popover is logic-only over it.',
    options: [{ label: 'Package carries the look; no wrapper classes' }],
  },
  {
    title: 'positionerClassName — temporary',
    detail:
      'PopoverContent takes positionerClassName for hosts above z-50 (e.g. z-80). Set it in the settings to see it on the Positioner. Used by 8 files plus two shared pass-throughs; removed with Tooltip’s positionerClassName and showArrow.',
    options: [{ label: 'Kept for now, explicit per site' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const PopoverPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const stockRead = usePopupReadout('[data-slot=popover-content].pg-stock');
  const todayRead = usePopupReadout('[data-slot=popover-content].pg-dash');

  const tokens = <TokensTable component='Popover' tokens={POPOVER_TOKENS} />;
  const notes = (
    <Note>
      The package Popover (Base UI) is shadcn’s with the dashboard’s card look: a{' '}
      <code>bg-popover</code> panel, content-sized (<code>w-fit</code>), <code>rounded-md</code>{' '}
      (6px), a 1px <code>border</code>, <code>p-4</code>, <code>shadow-md</code> and no ring, with
      the Positioner at <code>isolate z-50</code> and a 4px <code>sideOffset</code>. It reads only
      tokens. <code>positionerClassName</code> is temporary: it lifts the Positioner for hosts above
      z-50 and goes with Tooltip’s in the removal wave. ui/Popover keeps the <code>trigger</code>{' '}
      prop, Radix-style dismiss and focus handlers, <code>focusRef</code> and <code>anchor</code>,
      and draws nothing itself. Plan: <code>https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1</code>
      .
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
              className={cn('pg-stock', s.className)}
              positionerClassName={s.positionerClassName}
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
      dashboardLabel='Dashboard · @/components/ui/Popover, logic-only over the package'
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
            className={cn('pg-dash', s.className)}
            positionerClassName={s.positionerClassName}
          >
            <Inner s={s} stock />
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
            <TextControl
              label='positionerClassName (temporary)'
              value={s.positionerClassName}
              onChange={v => set('positionerClassName', v)}
              mono
              placeholder='z-80'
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
              title='Popover looks'
              description='Three popover looks. ui/Popover now draws the package’s card, so both columns use the same classes; the pinned popovers above are the real components.'
            >
              <LooksTable looks={LOOKS} plannedLabel='@xyne/ui Popover' />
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
