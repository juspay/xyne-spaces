import { ReactElement, ReactNode, useState } from 'react';
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { Check, CheckIcon, MinusIcon } from 'lucide-react';
import { Checkbox } from '@xyne/ui/components/checkbox';
import { Label } from '@xyne/ui/components/label';
import { Checkbox as DashCheckbox } from '@/components/ui/Checkbox/Checkbox';
import { Switch as DashSwitch } from '@/components/ui/Switch';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Checkbox playground. Stock @xyne/ui Checkbox (Base UI) with a control for every prop, plus the
 * plan's undecided options (the 12px sm size, a bg-card off-box) and its two planned package
 * edits (P1: a filled box with a minus for mixed; P2: dim when disabled) drawn as opt-in previews,
 * since none of them has landed. With "Dashboard usage" on, today's ui/Checkbox sits next to it
 * (https://claude.ai/artifact/GNfzdN9fYGMsSzKjdUNeaz).
 */

const STATES = ['off', 'on', 'mixed'] as const;
type CheckState = (typeof STATES)[number];

const SIZES = ['md · stock 16px', 'sm · 12px (D-C1, undecided)'] as const;
type Size = (typeof SIZES)[number];
// The plan's sm through the wrapper
const SM = 'size-3 rounded-[3px] [&_svg]:size-2.5';

const FILLS = ['transparent (stock)', 'bg-card (today, F2)'] as const;
type Fill = (typeof FILLS)[number];

interface Settings {
  state: CheckState;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  invalid: boolean;
  label: string;
  className: string;
  size: Size;
  fill: Fill;
  p1: boolean;
  p2: boolean;
}

const DEFAULTS: Settings = {
  state: 'on',
  disabled: false,
  readOnly: false,
  required: false,
  invalid: false,
  label: 'Notify me',
  className: '',
  size: 'md · stock 16px',
  fill: 'transparent (stock)',
  p1: false,
  p2: false,
};

const extraClasses = (s: Pick<Settings, 'size' | 'fill' | 'className'>): string =>
  cn(s.size.startsWith('sm') && SM, s.fill.startsWith('bg-card') && 'bg-card', s.className);

// ---- Planned package edits (not landed) ---------------------------------------------------------

// The stock root classes, copied from packages/xyne-ui/src/components/checkbox/index.tsx
const STOCK_ROOT =
  'peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input transition-colors outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary';
// P1: mixed gets the checked fill
const P1_ROOT =
  'data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground';
// P2 (D-C3): the root is a span, so `disabled:` never matches; Base UI sets data-disabled
const P2_ROOT = 'data-disabled:cursor-not-allowed data-disabled:opacity-50';

type BoxProps = Omit<CheckboxPrimitive.Root.Props, 'className'> & {
  className?: string | undefined;
};

/** The stock Checkbox with the planned edits applied, for previewing them before they land. */
const PlannedCheckbox = ({
  p1,
  p2,
  className,
  ...props
}: BoxProps & { p1: boolean; p2: boolean }): ReactElement => (
  <CheckboxPrimitive.Root
    data-slot='checkbox'
    className={cn(STOCK_ROOT, p1 && P1_ROOT, p2 && P2_ROOT, className)}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      data-slot='checkbox-indicator'
      className='grid place-content-center text-current transition-none [&>svg]:size-3.5'
    >
      {p1 && props.indeterminate ? <MinusIcon /> : <CheckIcon />}
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
);

/** Stock unless an edit preview is on. */
const XyneBox = ({
  p1 = false,
  p2 = false,
  ...props
}: BoxProps & { p1?: boolean; p2?: boolean }): ReactElement =>
  p1 || p2 ? <PlannedCheckbox p1={p1} p2={p2} {...props} /> : <Checkbox {...props} />;

const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, m] = useMeasured(
    el => {
      const cs = getComputedStyle(el);
      return `${px(el.getBoundingClientRect().width)} box · corner ${px(cs.borderTopLeftRadius)}`;
    },
    root => root.querySelector<HTMLElement>('[data-slot=checkbox], label > span:first-child'),
  );
  return (
    <div className='flex flex-col items-center gap-2'>
      <div ref={ref} className='flex'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>{m ?? '–'}</span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Checkbox reads (packages/xyne-ui/src/components/checkbox/index.tsx). */
export const CHECKBOX_TOKENS: readonly TokenUse[] = [
  { token: 'input', uses: ['off: border (fill is transparent)'] },
  {
    token: 'primary',
    uses: ['on: fill and border', 'invalid and on: border', 'mixed after P1: fill and border'],
  },
  { token: 'primary-foreground', uses: ['on: tick (text-current)', 'mixed after P1: minus'] },
  { token: 'ring', uses: ['focus-visible: border, and ring at 50%'] },
  { token: 'destructive', uses: ['aria-invalid: border, and ring at 20%'] },
  {
    token: 'card',
    uses: [],
    dormant: 'F2 option only: today’s off-box fill (bg-card), if the wrapper keeps it',
  },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const noop = (): void => undefined;

/** The plan's wrapper sketch: a Label holding the @xyne/ui box (with P1) and today's label text. */
const Wrapped = ({
  checked = false,
  indeterminate = false,
  disabled = false,
  size = 'md',
  label,
  ariaLabel,
  className,
}: {
  checked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md';
  label?: string;
  ariaLabel?: string;
  className?: string;
}): ReactElement => (
  <Label className={cn('w-fit', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
    <PlannedCheckbox
      p1
      p2={false}
      checked={checked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={label ? undefined : (ariaLabel ?? 'checkbox')}
      className={cn(size === 'sm' && SM, className)}
    />
    {label && (
      <span
        className={
          size === 'sm'
            ? 'text-xs font-normal text-muted-foreground'
            : 'text-[13px] font-medium text-foreground'
        }
      >
        {label}
      </span>
    )}
  </Label>
);

const Today = ({ size = 'md', label }: { size?: 'sm' | 'md'; label: string }): ReactElement => (
  <>
    <DashCheckbox checked={false} onChange={noop} size={size} label={label} />
    <DashCheckbox checked onChange={noop} size={size} label={label} />
    <DashCheckbox checked={false} indeterminate onChange={noop} size={size} label={label} />
    <DashCheckbox checked disabled onChange={noop} size={size} label={label} />
  </>
);

const Planned = ({ size = 'md', label }: { size?: 'sm' | 'md'; label: string }): ReactElement => (
  <>
    <Wrapped size={size} label={label} />
    <Wrapped size={size} label={label} checked />
    <Wrapped size={size} label={label} indeterminate />
    <Wrapped size={size} label={label} checked disabled />
  </>
);

// Native boxes, each with its area's tint (literal so Tailwind generates them)
const NATIVE_TINTS = [
  ['accent-action-primary', 'size-4 accent-action-primary', 'ManageSectionChannelsDialog:38'],
  ['accent-primary', 'size-4 accent-primary', 'TicketReportsScreen:659'],
  ['accent-black', 'w-4 h-4 cursor-pointer accent-black', 'RecordingsScreen:750'],
  ['accent-emerald-500', 'h-3.5 w-3.5 accent-emerald-500', 'KnowledgeBasePicker:675'],
  ['accent-blue-500', 'w-4 h-4 rounded accent-blue-500 cursor-pointer', 'ScreenPickerModal:227'],
  [
    'accent-(--destructive)',
    'mt-0.5 h-4 w-4 shrink-0 accent-(--destructive)',
    'DeleteTranscriptToggle:40',
  ],
  [
    'text-sky-600 (no effect)',
    'h-4 w-4 rounded border-border text-sky-600 focus:ring-sky-500',
    'ConfluenceMigrationScreen:492',
  ],
  ['browser default', 'w-4 h-4 cursor-pointer', 'gridSelection:78'],
] as const;

const Native = ({ cls, title }: { cls: string; title: string }): ReactElement => (
  <span className='flex flex-col items-center gap-1'>
    <input
      type='checkbox'
      defaultChecked
      className={cls}
      aria-label={title}
      data-track-category='ComponentsPlayground'
      data-track-name='Checkbox look'
    />
    <span className='font-mono text-[10px] text-muted-foreground'>{title}</span>
  </span>
);

const HAND_ON =
  'flex h-4 w-4 cursor-pointer items-center justify-center rounded border border-primary bg-primary';
const HAND_OFF =
  'h-4 w-4 cursor-pointer rounded border border-border bg-card transition-colors hover:border-muted-foreground';

const GRANT =
  'rounded-md border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide transition';

export const LOOKS: readonly Look[] = [
  {
    id: 'md',
    name: 'ui/Checkbox, md',
    where: 'Batch 1 · 54 sites share the wrapper (components/ui/Checkbox/Checkbox.tsx)',
    today: <Today label='Notify' />,
    planned: <Planned label='Notify' />,
    mapping:
      "<Checkbox checked onChange={…} label='Notify' /> — call sites unchanged; the wrapper becomes Label + @xyne/ui Checkbox + today’s 13px/500 label span",
    note: '18px → 16px box (D-C1), transparent off-box (F2), focus ring appears (F3). Mixed is drawn with P1 (not landed).',
    undecided: true,
  },
  {
    id: 'sm',
    name: 'ui/Checkbox, sm',
    where: 'Part of the same 54 sites',
    today: <Today size='sm' label='Notify' />,
    planned: <Planned size='sm' label='Notify' />,
    mapping: "size='sm' → className='size-3 rounded-[3px] [&_svg]:size-2.5' in the wrapper",
    note: 'Stays 12px (D-C1). Label keeps 12px muted (D-C5).',
    undecided: true,
  },
  {
    id: 'native',
    name: 'Native checkboxes with a per-area tint',
    where:
      'Batch 2 · 28 sites in dialogs and forms (row-style ones in Batch 3; listbox options excluded)',
    today: (
      <>
        {NATIVE_TINTS.map(([title, cls]) => (
          <Native key={title} cls={cls} title={title} />
        ))}
      </>
    ),
    planned: <Wrapped checked ariaLabel='Native swapped' />,
    mapping: '<input type=checkbox className=accent-…> → <Checkbox checked onChange={…} />',
    note: 'Every tint becomes primary (F4). Four sites set text-* on a native box, which does nothing.',
    undecided: true,
  },
  {
    id: 'hand',
    name: 'Hand-drawn 16px box in table rows',
    where: 'Batch 4 · TicketTable/TicketListRow:111, TicketColumnsRow:302',
    today: (
      <>
        <span className={HAND_OFF} />
        <span className={HAND_ON}>
          <Check className='h-3 w-3 text-primary-foreground' strokeWidth={3} />
        </span>
        <span className='text-muted-foreground'>(revealed on row hover)</span>
      </>
    ),
    planned: (
      <>
        <Wrapped ariaLabel='Select ticket' />
        <Wrapped checked ariaLabel='Select ticket' />
      </>
    ),
    mapping:
      "<button className={checked ? '…bg-primary' : '…bg-card'}> → <Checkbox aria-label=… />",
    note: 'Drops the untyped buttons (they default to submit). The plan doesn’t say whether the hover reveal stays here. Off-box loses bg-card (F2).',
    undecided: true,
  },
  {
    id: 'grid',
    name: 'DataGrid selected-row box',
    where: 'Batch 4 · gridSelection:110 (the native header :74 and row :123 are Batch 3)',
    today: (
      <>
        <span className='flex h-4 w-4 cursor-pointer items-center justify-center rounded bg-blue-600'>
          <CheckIcon className='h-3 w-3 text-white' strokeWidth={3} />
        </span>
        <input
          type='checkbox'
          className='h-4 w-4 cursor-pointer'
          aria-label='Row (on hover)'
          data-track-category='ComponentsPlayground'
          data-track-name='Checkbox look'
        />
        <span className='text-sm text-muted-foreground'>12</span>
      </>
    ),
    planned: (
      <>
        <Wrapped checked ariaLabel='Selected row' />
        <Wrapped ariaLabel='Row (on hover)' />
        <span className='text-sm text-muted-foreground'>12</span>
      </>
    ),
    mapping: 'bg-blue-600 box and native box → <Checkbox />, keeping the row-number / hover reveal',
    note: 'blue-600 becomes primary (F4).',
    undecided: true,
  },
  {
    id: 'grant',
    name: '“Grant / Granted” pill',
    where: 'Batch 4 · KnowledgeBasePicker:550 (collections), :630 (folders)',
    today: (
      <>
        <span className={cn(GRANT, 'border-border bg-card text-foreground/80')}>Grant all</span>
        <span className={cn(GRANT, 'border-emerald-500 bg-emerald-100 text-emerald-700')}>
          Granted
        </span>
        <span
          className={cn(
            GRANT,
            'cursor-not-allowed border-border bg-card text-foreground/80 opacity-60',
          )}
        >
          Grant
        </span>
      </>
    ),
    planned: (
      <>
        <Wrapped size='sm' label='Grant all' />
        <Wrapped size='sm' label='Granted' checked />
        <Wrapped size='sm' label='Grant' disabled />
      </>
    ),
    mapping: "text pill acting as a checkbox → <Checkbox size='sm' label=… />",
    note: 'Emerald becomes primary (F4). The plan counts KnowledgeBasePicker ×3 in Batch 4 but tags the :666 native box Batch 2.',
    undecided: true,
  },
  {
    id: 'compare-card',
    name: 'Whole-row toggle card',
    where: 'Batch 4 · CompareSelectRow (1 site)',
    today: (
      <>
        <CompareCard selected={false} today />
        <CompareCard selected today />
      </>
    ),
    planned: (
      <>
        <CompareCard selected={false} />
        <CompareCard selected />
      </>
    ),
    mapping: 'keep the card (role=button aria-pressed, ring); the hand-drawn box → <Checkbox />',
    note: 'Today’s box is 18px rounded-md with a muted-foreground/40 border; the stock box is 16px.',
  },
  {
    id: 'perm-row',
    name: 'EditApp permission row',
    where: 'Batch 4 · EditAppForm:736 (its inner box at :756 is one of Batch 1’s nameless sites)',
    today: (
      <div className='w-56 divide-y divide-border rounded-md border border-border'>
        {[true, false].map(on => (
          <div key={String(on)} className='group flex items-start gap-2.5 px-3 py-2'>
            <span className='pointer-events-none mt-0.5'>
              <DashCheckbox checked={on} onChange={noop} label='' ariaLabel='scope' />
            </span>
            <div>
              <div className='font-mono text-xs text-foreground'>tickets:read</div>
              <div className='mt-0.5 text-[11px] leading-tight text-muted-foreground'>
                Read tickets
              </div>
            </div>
          </div>
        ))}
      </div>
    ),
    planned: (
      <div className='w-56 divide-y divide-border rounded-md border border-border'>
        {[true, false].map(on => (
          <Label key={String(on)} className='items-start gap-2.5 px-3 py-2 font-normal'>
            <PlannedCheckbox p1 p2={false} checked={on} className='mt-0.5' />
            <div>
              <div className='font-mono text-xs text-foreground'>tickets:read</div>
              <div className='mt-0.5 text-[11px] leading-tight text-muted-foreground'>
                Read tickets
              </div>
            </div>
          </Label>
        ))}
      </div>
    ),
    mapping: 'role=button aria-pressed row + decorative box → <Label> row holding one <Checkbox />',
  },
  {
    id: 'switches',
    name: 'Switches that become checkboxes (D3)',
    where:
      'Batch 5 · 32 sites (29 live D3 row A, 3 row C); each file lands after the switch migration touches it',
    today: (
      <>
        <DashSwitch checked onCheckedChange={noop} aria-label='ui/Switch' />
        <DashSwitch checked={false} onCheckedChange={noop} aria-label='ui/Switch off' />
        <DashSwitch checked variant='desk' onCheckedChange={noop} aria-label='desk Switch' />
        <span className='relative h-[18px] w-[28px] shrink-0 rounded-full bg-[#6276BE] transition-colors'>
          <span className='absolute top-[3px] left-[3px] h-[12px] w-[12px] translate-x-[10px] rounded-full bg-background transition-transform' />
        </span>
        <span className='text-[13px] leading-[18px] tracking-[-0.2px] text-[#505b62]'>
          Required
        </span>
      </>
    ),
    planned: (
      <>
        <Wrapped checked label='Required' />
        <Wrapped label='Show in Create' />
      </>
    ),
    mapping: '<Switch checked onCheckedChange={…} /> → <Checkbox checked onChange={…} label=… />',
    note: 'D3 is settled. onCheckedChange renames to onChange; events change from CLICK {toChecked} to SELECTION_CHANGE {checked} (tell analytics). #6276be falls under F4.',
  },
];

function CompareCard({
  selected,
  today = false,
}: {
  selected: boolean;
  today?: boolean;
}): ReactElement {
  return (
    <div
      className={cn(
        'group/cmp flex w-40 cursor-pointer items-stretch gap-2 rounded-2xl transition',
        selected ? 'bg-primary/4 ring-1 ring-primary' : 'hover:bg-muted/40',
      )}
    >
      <div
        className={cn(
          'flex w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-l-2xl py-3 transition-colors',
          selected ? 'bg-primary/[0.07]' : 'bg-muted/30 group-hover/cmp:bg-muted/50',
        )}
      >
        {today ? (
          <span
            className={cn(
              'flex size-[18px] items-center justify-center rounded-md border transition',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/40 text-transparent group-hover/cmp:border-muted-foreground/70',
            )}
          >
            <Check size={12} strokeWidth={3} />
          </span>
        ) : (
          <PlannedCheckbox p1 p2={false} checked={selected} aria-label='Compare' />
        )}
      </div>
      <span className='self-center text-xs text-foreground'>Model B</span>
    </div>
  );
}

// ---- Open decisions -----------------------------------------------------------------------------

export const DECISIONS: readonly Decision[] = [
  {
    title: 'D-C1 · Sizes',
    detail: 'md drops 18px → 16px (stock). sm stays 12px through the wrapper.',
    options: [
      {
        label: 'md 16px, sm 12px (recommended)',
        preview: (
          <>
            <Checkbox defaultChecked aria-label='md 16' />
            <Checkbox defaultChecked className={SM} aria-label='sm 12' />
          </>
        ),
      },
      {
        label: 'Today: md 18px, sm 12px',
        preview: (
          <>
            <DashCheckbox checked onChange={noop} label='' ariaLabel='md 18' />
            <DashCheckbox checked onChange={noop} size='sm' label='' ariaLabel='sm 12' />
          </>
        ),
      },
    ],
  },
  {
    title: 'D-C2 · Four filter sites',
    detail:
      'DeskMetrics:2822 “Include previously created tickets”, SDLC Knowledge:690 and Wiki:385 “Show archived”, SettingsModal:635 (skills). The switch work proposes Switch for all four.',
    options: [
      { label: 'Toggle for the three view filters, Switch for SettingsModal (recommended)' },
      { label: 'Switch for all four' },
    ],
  },
  {
    title: 'D-C3 · Disabled never dims',
    detail:
      'The stock root is a span, so disabled:opacity-50 never matches. Turn on “P2” in Settings to compare.',
    options: [
      {
        label: 'Fix in the package, data-disabled: variants (P2, recommended)',
        preview: <PlannedCheckbox p1={false} p2 defaultChecked disabled aria-label='P2' />,
      },
      {
        label: 'Dim the row in the wrapper',
        preview: (
          <Label className='opacity-50'>
            <Checkbox defaultChecked disabled aria-label='wrapper dims' />
            <span className='text-[13px] font-medium'>Label</span>
          </Label>
        ),
      },
      {
        label: 'Stock today',
        preview: <Checkbox defaultChecked disabled aria-label='stock disabled' />,
      },
    ],
  },
  {
    title: 'D-C4 · Analytics name',
    detail: '14 sites that send nothing today would start sending events.',
    options: [
      { label: 'label || ariaLabel, plus names for the 8 nameless sites (recommended)' },
      { label: 'Keep today’s label ?? “CHECKBOX”' },
    ],
  },
  {
    title: 'D-C5 · Label type',
    options: [
      {
        label: 'Keep 13px/500 (md) and 12px muted (sm) in the wrapper span (recommended)',
        preview: <Wrapped checked label='Notify me' />,
      },
      {
        label: 'Stock Label: 14px/500, leading-none',
        preview: (
          <Label>
            <Checkbox defaultChecked />
            Notify me
          </Label>
        ),
      },
    ],
  },
  {
    title: 'D-C6 · Enter key',
    options: [
      { label: 'Wrapper stops Enter on the root, so it doesn’t submit forms (recommended)' },
      { label: 'Leave Base UI’s behaviour' },
    ],
  },
  {
    title: 'D-C7 · Picker rows already on ui/Checkbox',
    detail: 'CallAskAI:409, RecordingAskAI:394, AddOrgMember:160.',
    options: [
      { label: 'Take the new look now, revisit with Select/Combobox (recommended)' },
      { label: 'Hold them back' },
    ],
  },
  {
    title: 'F1 · Ticked fill',
    activeColor: true,
    options: [
      {
        label: 'primary with a primary-foreground tick (proposal)',
        preview: <Checkbox defaultChecked aria-label='primary' />,
      },
      {
        label: 'green #619f4e',
        preview: (
          <Checkbox
            defaultChecked
            aria-label='green'
            className='data-checked:border-[#619f4e] data-checked:bg-[#619f4e]'
          />
        ),
      },
      {
        label: 'foreground',
        preview: (
          <Checkbox
            defaultChecked
            aria-label='foreground'
            className='data-checked:border-foreground data-checked:bg-foreground data-checked:text-background'
          />
        ),
      },
    ],
  },
  {
    title: 'F2 · Off-box fill',
    detail:
      'Stock is transparent; a white box reads as a hole on tinted rows. Switch it in Settings.',
    options: [
      {
        label: 'Transparent (stock, proposal)',
        preview: (
          <span className='flex gap-2 rounded bg-muted p-2'>
            <Checkbox aria-label='transparent' />
          </span>
        ),
      },
      {
        label: 'bg-card in the wrapper (today)',
        preview: (
          <span className='flex gap-2 rounded bg-muted p-2'>
            <Checkbox aria-label='card' className='bg-card' />
          </span>
        ),
      },
    ],
  },
  {
    title: 'F3 · Focus ring',
    detail: 'There is no ring today. Tab to the preview to see it.',
    options: [{ label: 'Keep border-ring + ring-ring/50 (proposal)' }, { label: 'Another ring' }],
  },
  {
    title: 'F4 · Per-area tints',
    activeColor: true,
    detail:
      'desk-accent, blue-500/600, sky-600, emerald-500, destructive, black, action-primary, #6276be and a foreground fill are in use today.',
    options: [
      {
        label: 'All become primary (proposal)',
        preview: <Checkbox defaultChecked aria-label='primary' />,
      },
      {
        label: 'Keep per-area tints',
        preview: (
          <>
            {NATIVE_TINTS.slice(0, 6).map(([title, cls]) => (
              <input
                key={title}
                type='checkbox'
                defaultChecked
                data-track-category='ComponentsPlayground'
                data-track-name='Checkbox look'
                className={cls}
                aria-label={title}
              />
            ))}
          </>
        ),
      },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const props = [
    s.state === 'on' && 'checked',
    s.state === 'off' && 'checked={false}',
    s.state === 'mixed' && 'indeterminate',
    'onCheckedChange={setChecked}',
    s.disabled && 'disabled',
    s.readOnly && 'readOnly',
    s.required && 'required',
    s.invalid && 'aria-invalid',
    extraClasses(s) && `className='${extraClasses(s)}'`,
  ].filter(Boolean);
  const box = `<Checkbox ${props.join(' ')} />`;
  const lines = [
    "import { Checkbox } from '@xyne/ui/components/checkbox';",
    ...(s.label ? ["import { Label } from '@xyne/ui/components/label';"] : []),
    '',
    ...(s.label ? ['<Label>', `  ${box}`, `  ${s.label}`, '</Label>'] : [box]),
  ];
  if (s.p1 || s.p2)
    lines.push(
      '',
      `// Previewing planned package edits, not landed: ${[s.p1 && 'P1 (mixed = minus on primary)', s.p2 && 'P2 (data-disabled dims)'].filter(Boolean).join(', ')}`,
    );
  return lines.join('\n');
};

const STATE_GRID: readonly {
  name: string;
  props: CheckboxPrimitive.Root.Props;
  invalid?: boolean;
}[] = [
  { name: 'off', props: { checked: false } },
  { name: 'on', props: { checked: true } },
  { name: 'mixed', props: { checked: false, indeterminate: true } },
  { name: 'disabled off', props: { checked: false, disabled: true } },
  { name: 'disabled on', props: { checked: true, disabled: true } },
  { name: 'invalid', props: { checked: false }, invalid: true },
  { name: 'invalid on', props: { checked: true }, invalid: true },
  { name: 'read-only on', props: { checked: true, readOnly: true } },
];

export const CheckboxPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const boxProps: BoxProps = {
    checked: s.state === 'on',
    indeterminate: s.state === 'mixed',
    onCheckedChange: c => set('state', c ? 'on' : 'off'),
    disabled: s.disabled,
    readOnly: s.readOnly,
    required: s.required,
    className: extraClasses(s),
  };
  const box = <XyneBox p1={s.p1} p2={s.p2} {...boxProps} aria-invalid={s.invalid || undefined} />;
  const preview = (
    <Measured>
      {s.label ? (
        <Label>
          {box}
          {s.label}
        </Label>
      ) : (
        <XyneBox
          p1={s.p1}
          p2={s.p2}
          {...boxProps}
          aria-invalid={s.invalid || undefined}
          aria-label='Checkbox'
        />
      )}
    </Measured>
  );

  const tokens = <TokensTable component='Checkbox' tokens={CHECKBOX_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Checkbox on Base UI: a 16px span with a hidden input, transparent when
      off, primary when ticked, and an <code>after:</code> hit area 12px wider and 8px taller. Mixed
      has no styling yet, so it reads as an outlined box with a tick; the plan’s package edit P1
      fills it and draws a minus. The root is a span, so <code>disabled:opacity-50</code> never
      matches (P2 / D-C3). Both are opt-in previews in Settings until they land. The dashboard keeps
      its wrapper API (<code>checked</code>, <code>onChange(checked)</code>, <code>label</code>,{' '}
      <code>size</code>, …) rebuilt on this component. Plan:{' '}
      <code>https://claude.ai/artifact/GNfzdN9fYGMsSzKjdUNeaz</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={preview}
      code={toCode(s)}
      dashboardLabel='Dashboard today · @/components/ui/Checkbox, same state'
      dashboardPreview={
        <Measured>
          <DashCheckbox
            checked={s.state === 'on'}
            indeterminate={s.state === 'mixed'}
            onChange={c => set('state', c ? 'on' : 'off')}
            disabled={s.disabled}
            size={s.size.startsWith('sm') ? 'sm' : 'md'}
            label={s.label}
            ariaLabel='Checkbox'
          />
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <SelectControl
              label='state (checked / indeterminate)'
              value={s.state}
              options={STATES}
              onChange={v => set('state', v)}
            />
            <ToggleControl
              label='disabled'
              checked={s.disabled}
              onChange={v => set('disabled', v)}
            />
            <ToggleControl
              label='readOnly'
              checked={s.readOnly}
              onChange={v => set('readOnly', v)}
            />
            <ToggleControl
              label='required'
              checked={s.required}
              onChange={v => set('required', v)}
            />
            <ToggleControl
              label='aria-invalid'
              checked={s.invalid}
              onChange={v => set('invalid', v)}
            />
            <TextControl
              label='label (wraps it in Label)'
              value={s.label}
              onChange={v => set('label', v)}
              placeholder='empty = aria-label only'
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='mt-0.5'
            />
          </ControlGroup>
          <ControlGroup title='Proposed, not decided'>
            <SelectControl
              label='size (wrapper)'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
              hint={s.size.startsWith('sm') ? SM : 'Today’s md is 18px'}
            />
            <SelectControl
              label='off-box fill (F2)'
              value={s.fill}
              options={FILLS}
              onChange={v => set('fill', v)}
            />
          </ControlGroup>
          <ControlGroup title='Planned package edits, not landed'>
            <ToggleControl
              label='P1 · mixed: minus on primary'
              checked={s.p1}
              onChange={v => set('p1', v)}
              hint='Set state to mixed to see it'
            />
            <ToggleControl
              label='P2 · disabled dims (D-C3)'
              checked={s.p2}
              onChange={v => set('p2', v)}
              hint='data-disabled: instead of disabled:'
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'states',
          label: 'States',
          content: (
            <div className='grid grid-cols-2 gap-3 sm:grid-cols-4' data-inspect-root>
              {STATE_GRID.map(({ name, props, invalid }) => (
                <div
                  key={name}
                  className='flex flex-col items-center gap-3 rounded-lg border border-border p-5'
                >
                  <XyneBox
                    p1={s.p1}
                    p2={s.p2}
                    {...props}
                    aria-invalid={invalid || undefined}
                    aria-label={name}
                    className={extraClasses(s)}
                  />
                  <span className='font-mono text-[11px] text-muted-foreground'>{name}</span>
                </div>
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
              description='The 8 looks the plan inventories, in its batch order. Today’s column uses the dashboard’s own Checkbox and Switch or each site’s exact classes; the planned column is the plan’s wrapper sketch on @xyne/ui, with mixed drawn as P1 would draw it.'
            >
              <LooksTable looks={LOOKS} plannedLabel='On @xyne/ui, as planned (P1 preview)' />
            </Block>
          ),
        },
        {
          id: 'edits',
          label: 'Package edits',
          content: (
            <Block
              title='Planned package edits (not landed)'
              description='packages/xyne-ui/src/components/checkbox/index.tsx. Each row is stock today next to the edit.'
            >
              <div className='grid gap-3 sm:grid-cols-2' data-inspect-root>
                <div className='flex flex-col gap-2 rounded-lg border border-border p-4'>
                  <span className='text-sm font-medium'>P1 · mixed</span>
                  <div className='flex items-center gap-4'>
                    <Checkbox indeterminate aria-label='stock mixed' />
                    <span className='text-xs text-muted-foreground'>stock</span>
                    <PlannedCheckbox p1 p2={false} indeterminate aria-label='P1 mixed' />
                    <span className='text-xs text-muted-foreground'>P1</span>
                  </div>
                  <code className='text-[11px] text-muted-foreground'>
                    + MinusIcon when indeterminate; + data-indeterminate:border-primary
                    data-indeterminate:bg-primary data-indeterminate:text-primary-foreground
                  </code>
                </div>
                <div className='flex flex-col gap-2 rounded-lg border border-border p-4'>
                  <span className='text-sm font-medium'>P2 · disabled (D-C3, undecided)</span>
                  <div className='flex items-center gap-4'>
                    <Checkbox defaultChecked disabled aria-label='stock disabled' />
                    <span className='text-xs text-muted-foreground'>stock</span>
                    <PlannedCheckbox p1={false} p2 defaultChecked disabled aria-label='P2' />
                    <span className='text-xs text-muted-foreground'>P2</span>
                  </div>
                  <code className='text-[11px] text-muted-foreground'>
                    disabled: → data-disabled:cursor-not-allowed data-disabled:opacity-50
                  </code>
                </div>
              </div>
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
