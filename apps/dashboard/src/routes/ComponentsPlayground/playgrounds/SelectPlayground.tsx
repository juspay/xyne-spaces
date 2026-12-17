import { ReactElement, useState } from 'react';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@xyne/ui/components/select';
import {
  Select as DashSelect,
  SelectContent as DashContent,
  SelectItem as DashItem,
  SelectTrigger as DashTrigger,
  SelectValue as DashValue,
} from '@/components/ui/Select';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Readout, usePopupReadout } from './popupReadout';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Select playground. Stock @xyne/ui Select (Base UI) with a control for every prop. With
 * "Dashboard usage" on, today's ui/Select (Radix, position popper) sits beside it with the same
 * options. Stock opens its list over the trigger by default; the wrapper ruling that opens it
 * below (P7, ruled by parent) is on by default here (https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1).
 */

const SIZES = ['default', 'sm'] as const;
type Size = (typeof SIZES)[number];
const SIDES = ['bottom', 'top'] as const;
type Side = (typeof SIDES)[number];

interface Settings {
  size: Size;
  placeholder: string;
  disabled: boolean;
  invalid: boolean;
  grouped: boolean;
  many: boolean;
  alignItemWithTrigger: boolean;
  side: Side;
  sideOffset: string;
  className: string;
  pinned: boolean;
}

const DEFAULTS: Settings = {
  size: 'default',
  placeholder: 'Pick a role',
  disabled: false,
  invalid: false,
  grouped: false,
  many: false,
  alignItemWithTrigger: false,
  side: 'bottom',
  sideOffset: '4',
  className: '',
  pinned: false,
};

const ROLES = ['Owner', 'Admin', 'Editor', 'Commenter', 'Viewer'] as const;
const MANY = Array.from({ length: 30 }, (_, i) => `Option ${i + 1}`);
const num = (v: string): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const noop = (): void => undefined;

const optionsOf = (s: Settings): readonly string[] => (s.many ? MANY : ROLES);

const toCode = (s: Settings): string => {
  const trig = [
    s.size !== 'default' && `size='${s.size}'`,
    s.className && `className='${s.className}'`,
  ]
    .filter(Boolean)
    .join(' ');
  const content = [
    !s.alignItemWithTrigger && 'alignItemWithTrigger={false}',
    s.side !== 'bottom' && `side='${s.side}'`,
    s.sideOffset !== '4' && `sideOffset={${num(s.sideOffset)}}`,
  ]
    .filter(Boolean)
    .join(' ');
  return [
    "import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@xyne/ui/components/select';",
    '',
    `<Select${s.disabled ? ' disabled' : ''}>`,
    `  <SelectTrigger${trig ? ' ' + trig : ''}${s.invalid ? ' aria-invalid' : ''}>`,
    `    <SelectValue placeholder='${s.placeholder}' />`,
    '  </SelectTrigger>',
    `  <SelectContent${content ? ' ' + content : ''}>`,
    ...(s.grouped
      ? [
          '    <SelectGroup>',
          '      <SelectLabel>Roles</SelectLabel>',
          '      …',
          '    </SelectGroup>',
        ]
      : ['    <SelectItem value="owner">Owner</SelectItem>', '    …']),
    '  </SelectContent>',
    '</Select>',
  ].join('\n');
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Select reads (packages/xyne-ui/src/components/select/index.tsx). */
export const SELECT_TOKENS: readonly TokenUse[] = [
  { token: 'input', uses: ['trigger border'] },
  { token: 'ring', uses: ['trigger focus ring'] },
  { token: 'destructive', uses: ['invalid border and ring'] },
  { token: 'popover', uses: ['list fill', 'scroll arrows'] },
  { token: 'popover-foreground', uses: ['list text'] },
  { token: 'foreground', uses: ['list edge (ring at 10%)'] },
  { token: 'accent', uses: ['highlighted row'] },
  { token: 'accent-foreground', uses: ['highlighted row text'] },
  { token: 'muted-foreground', uses: ['placeholder', 'chevron', 'group label'] },
  { token: 'border', uses: ['separator'] },
  { token: 'radius', uses: ['sm trigger corner: today an unresolved var() (P8, approved)'] },
];

// ---- Pieces -------------------------------------------------------------------------------------

const StockSelect = ({
  s,
  pinned,
  value,
  onValue,
}: {
  s: Settings;
  pinned: boolean;
  value: string | null;
  onValue: (v: string | null) => void;
}): ReactElement => (
  <Select
    value={value}
    onValueChange={onValue}
    disabled={s.disabled}
    {...(pinned ? { open: true, onOpenChange: noop } : {})}
  >
    <SelectTrigger
      size={s.size}
      className={`w-44 ${s.className}`}
      aria-invalid={s.invalid || undefined}
    >
      <SelectValue placeholder={s.placeholder} />
    </SelectTrigger>
    <SelectContent
      alignItemWithTrigger={s.alignItemWithTrigger}
      side={s.side}
      sideOffset={num(s.sideOffset)}
    >
      {s.grouped ? (
        <>
          <SelectGroup>
            <SelectLabel>Can edit</SelectLabel>
            {optionsOf(s)
              .slice(0, 3)
              .map(o => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
          </SelectGroup>
          <SelectSeparator />
          <SelectGroup>
            <SelectLabel>Read only</SelectLabel>
            {optionsOf(s)
              .slice(3)
              .map(o => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
          </SelectGroup>
        </>
      ) : (
        optionsOf(s).map(o => (
          <SelectItem key={o} value={o}>
            {o}
          </SelectItem>
        ))
      )}
    </SelectContent>
  </Select>
);

const TodaySelect = ({
  s,
  pinned,
  value,
  onValue,
}: {
  s: Settings;
  pinned: boolean;
  value: string;
  onValue: (v: string) => void;
}): ReactElement => (
  <DashSelect
    value={value}
    onValueChange={onValue}
    disabled={s.disabled}
    {...(pinned ? { open: true, onOpenChange: noop } : {})}
  >
    <DashTrigger
      size={s.size}
      className={`w-44 ${s.className}`}
      aria-invalid={s.invalid || undefined}
    >
      <DashValue placeholder={s.placeholder} />
    </DashTrigger>
    <DashContent>
      {optionsOf(s).map(o => (
        <DashItem key={o} value={o}>
          {o}
        </DashItem>
      ))}
    </DashContent>
  </DashSelect>
);

const TriggerPair = (): ReactElement => (
  <div className='flex items-center gap-2'>
    <Select>
      <SelectTrigger className='w-28'>
        <SelectValue placeholder='default' />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value='a'>A</SelectItem>
      </SelectContent>
    </Select>
    <Select>
      <SelectTrigger size='sm' className='w-28'>
        <SelectValue placeholder='sm' />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value='a'>A</SelectItem>
      </SelectContent>
    </Select>
  </div>
);

const TodayTriggerPair = (): ReactElement => (
  <div className='flex items-center gap-2'>
    <DashSelect>
      <DashTrigger className='w-28'>
        <DashValue placeholder='default' />
      </DashTrigger>
      <DashContent>
        <DashItem value='a'>A</DashItem>
      </DashContent>
    </DashSelect>
    <DashSelect>
      <DashTrigger size='sm' className='w-28'>
        <DashValue placeholder='sm' />
      </DashTrigger>
      <DashContent>
        <DashItem value='a'>A</DashItem>
      </DashContent>
    </DashSelect>
  </div>
);

// ---- Dashboard usage ----------------------------------------------------------------------------

const LOOKS: Look[] = [
  {
    id: 'triggers',
    name: 'Trigger sizes',
    where: '122 sites through ui/Select (54 files): default 36px, sm 32px',
    today: <TodayTriggerPair />,
    planned: <TriggerPair />,
    mapping: '<SelectTrigger size="sm"> and the default',
    note: 'Stock is 32px / 28px with 8px corners. The sm trigger’s corner reads an unresolved var(), so it renders square until the P8 fix lands.',
  },
];

const DECISIONS: Decision[] = [
  {
    title: 'P2 · Select joins the wave — applied',
    detail: '233 select sites; the biggest user of any popup.',
    options: [{ label: 'Stock base-nova Select on Base UI' }],
  },
  {
    title: 'P4 · Midnight listbox rules — applied',
    options: [
      {
        label:
          'The dashboard Select wrapper passes data-theme-tokens to the list and items; the package stays stock',
      },
    ],
  },
  {
    title: 'P5 · Selected and highlighted colour — applied; active colour, yours to confirm',
    options: [
      {
        label:
          'Keep today’s tokens: highlighted row accent, check in muted-foreground, no selected background',
      },
    ],
  },
  {
    title: 'P7 · Where the list opens — applied (ruled by parent)',
    detail:
      'The wrapper passes alignItemWithTrigger={false}; the package default is unchanged. Toggle it in the settings to compare with stock.',
    options: [{ label: 'List opens below the trigger, as today on all 122 sites' }],
  },
  {
    title: 'P8 · Small trigger corners — approved, lands with the Select commit',
    detail:
      'In Dashboard usage → Trigger sizes the sm trigger still renders square until the package edit lands in the migration phase.',
    options: [
      { label: 'Fix the var() in the package with the documented --theme(--radius-md) form' },
    ],
  },
  {
    title: 'P9 · Native select and GroupedSelectList — approved',
    options: [{ label: 'The 39 native <select>s and GroupedSelectList stay as they are' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const SelectPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const [stockVal, setStockVal] = useState<string | null>(null);
  const [todayVal, setTodayVal] = useState<string>('');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const stockRead = usePopupReadout('[data-slot=select-content]:not([data-state])');
  const todayRead = usePopupReadout('[data-slot=select-content][data-state]');

  const tokens = <TokensTable component='Select' tokens={SELECT_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Select on Base UI: a 32px (28px small) outline trigger with a chevron,
      and a <code>bg-popover</code> list with <code>shadow-md</code> and a ring edge. Items
      highlight with <code>accent</code> and show a check on the selected one; the list overlays the
      trigger (<code>alignItemWithTrigger</code>) unless told otherwise. Today’s ui/Select (Radix)
      draws a 36px (32px small) trigger with 6px corners, opens below the trigger and has a border
      instead of a ring. Nothing is edited in the package yet; the small-trigger radius fix (P8) is
      approved and lands with the Select commit. Plan:{' '}
      <code>https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex min-h-[260px] flex-col items-center gap-3 py-4'>
          <StockSelect s={s} pinned={false} value={stockVal} onValue={setStockVal} />
          <Readout value={stockRead} />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · @/components/ui/Select (Radix, position popper)'
      dashboardPreview={
        <div className='flex min-h-[260px] flex-col items-center gap-3 py-4'>
          <TodaySelect s={s} pinned={s.pinned} value={todayVal} onValue={setTodayVal} />
          <Readout value={todayRead} />
        </div>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Trigger'>
            <SelectControl
              label='size'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
            />
            <TextControl
              label='placeholder'
              value={s.placeholder}
              onChange={v => set('placeholder', v)}
            />
            <ToggleControl
              label='disabled'
              checked={s.disabled}
              onChange={v => set('disabled', v)}
            />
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
              placeholder='w-56'
            />
          </ControlGroup>
          <ControlGroup title='SelectContent'>
            <ToggleControl
              label='alignItemWithTrigger (P7, ruled by parent)'
              checked={s.alignItemWithTrigger}
              onChange={v => set('alignItemWithTrigger', v)}
              hint='Stock: on. Off (the default here) opens the list below the trigger, as today'
            />
            <SelectControl
              label='side'
              value={s.side}
              options={SIDES}
              onChange={v => set('side', v)}
            />
            <TextControl
              label='sideOffset'
              value={s.sideOffset}
              onChange={v => set('sideOffset', v)}
              mono
            />
            <ToggleControl
              label='groups + separator'
              checked={s.grouped}
              onChange={v => set('grouped', v)}
              hint='SelectGroup, SelectLabel, SelectSeparator (stock only; today’s has none)'
            />
            <ToggleControl
              label='30 options'
              checked={s.many}
              onChange={v => set('many', v)}
              hint='Shows the scroll arrows'
            />
            <ToggleControl
              label='pinned open (today’s list)'
              checked={s.pinned}
              onChange={v => set('pinned', v)}
              hint='Stock opens on click: Base UI’s Select does not mount a list pinned open'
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
              description='The trigger sizes side by side. Today’s column is the real ui/Select. Open the list from the preview above to compare the popups; the wrapper (P7) and the small-trigger fix (P8) are approved and have not landed.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Select' />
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
