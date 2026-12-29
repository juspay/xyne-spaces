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
 * Select playground. @xyne/ui Select (Base UI) as the package has it now: trigger
 * sizes sm 28 / default 32 / lg 36 / xl 40, a 6px-cornered list with p-1, 28px rows and a 300px
 * cap. With "Dashboard usage" on, the real ui/Select (a logic-only wrapper over the package, with lg
 * as its default trigger) sits beside it with the same options. The list opens below the trigger
 * (P7, ruled by parent) (https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1).
 */

const SIZES = ['sm', 'default', 'lg', 'xl'] as const;
type Size = (typeof SIZES)[number];
const SIZE_PX: Record<Size, number> = { sm: 28, default: 32, lg: 36, xl: 40 };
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
    s.alignItemWithTrigger && 'alignItemWithTrigger',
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
  { token: 'border', uses: ['list edge (1px border)', 'separator'] },
  { token: 'accent', uses: ['highlighted row'] },
  { token: 'accent-foreground', uses: ['highlighted row text'] },
  { token: 'muted-foreground', uses: ['placeholder', 'chevron', 'group label'] },
  { token: 'radius', uses: ['sm trigger corner: --theme(--radius-md) (P8, fixed 18 Dec)'] },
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
      className='pg-stock'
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
    <DashContent className='pg-dash'>
      {optionsOf(s).map(o => (
        <DashItem key={o} value={o}>
          {o}
        </DashItem>
      ))}
    </DashContent>
  </DashSelect>
);

const TriggerPair = (): ReactElement => (
  <div className='flex flex-wrap items-center gap-2'>
    {SIZES.map(size => (
      <Select key={size}>
        <SelectTrigger size={size} className='w-28'>
          <SelectValue placeholder={`${size} ${SIZE_PX[size]}`} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='a'>A</SelectItem>
        </SelectContent>
      </Select>
    ))}
  </div>
);

const TodayTriggerPair = (): ReactElement => (
  <div className='flex flex-wrap items-center gap-2'>
    {SIZES.map(size => (
      <DashSelect key={size}>
        <DashTrigger size={size} className='w-28'>
          <DashValue placeholder={`${size} ${SIZE_PX[size]}`} />
        </DashTrigger>
        <DashContent>
          <DashItem value='a'>A</DashItem>
        </DashContent>
      </DashSelect>
    ))}
  </div>
);

// ---- Dashboard usage ----------------------------------------------------------------------------

const LOOKS: Look[] = [
  {
    id: 'triggers',
    name: 'Trigger sizes',
    migrated: 'Select wave',
    where:
      '89 triggers in 61 files through ui/Select and SelectParts: lg 36px is the usual trigger (the wrapper’s default), sm 28px, xl 40px on the credential form',
    today: <TodayTriggerPair />,
    planned: <TriggerPair />,
    mapping: '<SelectTrigger size="sm" | "default" | "lg" | "xl">; ui/SelectTrigger defaults to lg',
    note: 'Heights sm 28 / default 32 / lg 36 / xl 40 on the package; corners are stock 8px (the sm corner uses --theme(--radius-md), fixed 18 Dec). Both columns are the real components.',
  },
];

export const DECISIONS: Decision[] = [
  {
    title: 'Migration state at 28 Dec — done',
    detail:
      'Every Select is on the package: ui/Select (b55e5c0280), the share, SLA and status Selects and the Search* lists (b5e8d35c6e, 4986dccd5c), and the 25 held-back triggers in four batches (2c6bcd8470, c16fbd24a0). Picking the selected row again no longer calls onValueChange (c16fbd24a0). The old Radix Select and @radix-ui/react-select are removed (cba0179148).',
    options: [{ label: 'Both columns of the looks table draw the package Select' }],
  },
  {
    title: 'P2 · Select joins the wave — applied',
    detail: 'The biggest user of any popup: 61 files, 89 triggers.',
    options: [{ label: 'Stock base-nova Select on Base UI' }],
  },
  {
    title: 'List look — applied in the package',
    detail:
      'The list is a 6px-cornered popover with a 1px border and shadow-md; p-1 on the list, rows 28px tall (py-1, text-sm), and a 300px cap (max-h min(300px, available height)) with scroll arrows. Width is never narrower than the trigger and grows to fit the longest option, up to 24rem; longer text ends in an ellipsis (23 Dec). Turn on “30 options” to see the cap.',
    options: [{ label: 'Package carries it; ui/Select is logic-only' }],
  },
  {
    title: 'Trigger sizes — sm 28 / default 32 / lg 36 / xl 40',
    detail: 'ui/SelectTrigger defaults to lg (36px), the dashboard’s usual trigger.',
    options: [{ label: 'Applied: size prop on the package trigger' }],
  },
  {
    title: 'P4 · Midnight listbox rules — removed (ruled 19 Dec)',
    detail:
      'The global Midnight listbox rule in global.css is deleted; selected rows use each component’s own check.',
    options: [
      {
        label:
          'The global Midnight listbox/option rule in global.css is deleted; Midnight selected rows fall back to each component’s own check or marker, with no new blue token',
      },
    ],
  },
  {
    title: 'P5 · Selected and highlighted colour — applied',
    detail: 'Today’s tokens are kept: accent on the highlighted row, no selected background.',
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
      'Ruled 18 Dec: the package default is alignItemWithTrigger={false} (opens below, as today); both behaviours stay available. Toggle it on in the settings to see the shadcn over-the-trigger form.',
    options: [{ label: 'List opens below the trigger, as today on every site' }],
  },
  {
    title: 'P8 · Small trigger corners — applied',
    detail: 'The package sm trigger now has the same rounded corner as the default (fixed 18 Dec).',
    options: [{ label: 'Done: the package uses the documented --theme(--radius-md) form' }],
  },
  {
    title: 'P11 · Positioning props — ruled (a), 18 Dec',
    detail:
      'PopoverContent and SelectContent take Base UI’s own optional props, flat and with the same names: anchor, collisionPadding, collisionAvoidance, collisionBoundary, sticky, arrowPadding, positionMethod, disableAnchorTracking, and container (Portal). Unset means Base UI’s default.',
    options: [{ label: 'Done in the package, committed' }],
  },
  {
    title: 'P9 · Native select and GroupedSelectList — approved',
    detail:
      'The native <select> elements and GroupedSelectList are not Radix Selects and stay as they are.',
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
  const stockRead = usePopupReadout('[data-slot=select-content].pg-stock');
  const stockRow = usePopupReadout('[data-slot=select-content].pg-stock [data-slot=select-item]');
  const todayRow = usePopupReadout('[data-slot=select-content].pg-dash [data-slot=select-item]');
  const todayRead = usePopupReadout('[data-slot=select-content].pg-dash');

  const tokens = <TokensTable component='Select' tokens={SELECT_TOKENS} />;
  const notes = (
    <Note>
      The package Select (Base UI) is shadcn’s with Xyne edits: trigger sizes <code>sm</code> 28,{' '}
      <code>default</code> 32, <code>lg</code> 36 and <code>xl</code> 40 (corners stay stock; the sm
      corner uses <code>--theme(--radius-md)</code>), a <code>bg-popover</code> list with a 1px
      border, <code>rounded-md</code> and <code>shadow-md</code>, <code>p-1</code> on the list, 28px
      rows, a 300px cap with scroll arrows, and <code>alignItemWithTrigger</code> off so the list
      opens below the trigger (ruled 18 Dec). ui/Select keeps the string-valued <code>value</code>{' '}
      API, collects item labels, hands focus to a dialog an item opens and defaults the trigger to{' '}
      <code>lg</code>; it draws nothing itself. Plan:{' '}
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
          <Readout value={stockRow ? `row ${stockRow}` : null} />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard · @/components/ui/Select, logic-only over the package (trigger defaults to lg)'
      dashboardPreview={
        <div className='flex min-h-[260px] flex-col items-center gap-3 py-4'>
          <TodaySelect s={s} pinned={s.pinned} value={todayVal} onValue={setTodayVal} />
          <Readout value={todayRead} />
          <Readout value={todayRow ? `row ${todayRow}` : null} />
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
              hint={`${SIZE_PX[s.size]}px tall`}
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
              hint='Stock: on. Package default since 18 Dec: off, so the list opens below the trigger, as today'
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
              label='pinned open (dashboard list)'
              checked={s.pinned}
              onChange={v => set('pinned', v)}
              hint='Pins the dashboard list open; the package side opens on click'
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
              title='Select looks'
              description='The four trigger sizes, wrapper and package. Open the lists from the previews above to compare rows, padding and the 300px cap.'
            >
              <LooksTable looks={LOOKS} plannedLabel='@xyne/ui Select' />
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
