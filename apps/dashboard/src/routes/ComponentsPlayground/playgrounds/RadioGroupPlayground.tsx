import { ReactElement, ReactNode, useState } from 'react';
import { Radio as RadioPrimitive } from '@base-ui/react/radio';
import { CheckTickSingle } from '@xyne/icons';
import { Label } from '@xyne/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@xyne/ui/components/radio-group';
import { Radio, RadioGroup as DashRadioGroup } from '@/components/ui/RadioGroup/RadioGroup';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * RadioGroup playground. Stock @xyne/ui RadioGroup and RadioGroupItem (Base UI) with a control
 * for every prop. The checked look (V3) and the unchecked ring (C2) are open colour decisions, so
 * they are options here, stock by default. With "Dashboard usage" on, today's ui/RadioGroup sits
 * next to it and the sections show the plan's looks
 * (https://claude.ai/artifact/WLhqyLa83JpPAegpjcrtYL).
 */

const OPTIONS = [
  { value: 'public', label: 'Public', sub: 'Anyone in the workspace can join' },
  { value: 'private', label: 'Private', sub: 'Only people you invite' },
  { value: 'archived', label: 'Archived', sub: 'Read-only' },
] as const;
type Value = (typeof OPTIONS)[number]['value'];

const CHECKED = [
  '(b) stock: primary disc, white dot',
  '(a) today: primary ring, primary dot',
  '(c) foreground/80 disc, 4px dot',
  '(d) foreground disc, 8px dot',
] as const;
type Checked = (typeof CHECKED)[number];
const RINGS = [
  'stock: 1px input',
  'foreground/25 (SDLC cards)',
  'today: 1.5px secondary-foreground/50',
] as const;
type Ring = (typeof RINGS)[number];
const LAYOUTS = ['vertical (stock grid gap-2)', 'vertical gap-3 (today)', 'horizontal'] as const;
type Layout = (typeof LAYOUTS)[number];

interface Settings {
  value: Value | 'none';
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  invalid: boolean;
  itemDisabled: boolean;
  subtext: boolean;
  layout: Layout;
  className: string;
  checked: Checked;
  ring: Ring;
}

const DEFAULTS: Settings = {
  value: 'public',
  disabled: false,
  readOnly: false,
  required: false,
  invalid: false,
  itemDisabled: false,
  subtext: false,
  layout: 'vertical (stock grid gap-2)',
  className: '',
  checked: CHECKED[0],
  ring: RINGS[0],
};

const LAYOUT_CLASS = Object.fromEntries([
  ['vertical (stock grid gap-2)', ''],
  ['vertical gap-3 (today)', 'gap-3'],
  ['horizontal', 'flex w-auto gap-4'],
]) as Record<Layout, string>;

// ---- The open looks (V3, C2), drawn on a copy of the stock item ---------------------------------

// Stock item classes, copied from packages/xyne-ui/src/components/radio-group/index.tsx
const STOCK_ITEM =
  'group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-input outline-none group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary';

const CHECKED_ITEM = Object.fromEntries([
  ['(b) stock: primary disc, white dot', ''],
  [
    '(a) today: primary ring, primary dot',
    'data-checked:border-[1.5px] data-checked:border-primary data-checked:bg-transparent',
  ],
  [
    '(c) foreground/80 disc, 4px dot',
    'data-checked:border-foreground/80 data-checked:bg-foreground/80',
  ],
  ['(d) foreground disc, 8px dot', 'data-checked:border-foreground data-checked:bg-foreground'],
]) as Record<Checked, string>;
const CHECKED_DOT = Object.fromEntries([
  ['(b) stock: primary disc, white dot', 'size-2 bg-primary-foreground'],
  ['(a) today: primary ring, primary dot', 'size-2 bg-primary'],
  ['(c) foreground/80 disc, 4px dot', 'size-1 bg-background'],
  ['(d) foreground disc, 8px dot', 'size-2 bg-background'],
]) as Record<Checked, string>;
const RING_ITEM = Object.fromEntries([
  ['stock: 1px input', ''],
  ['foreground/25 (SDLC cards)', 'border-foreground/25'],
  ['today: 1.5px secondary-foreground/50', 'border-[1.5px] border-secondary-foreground/50'],
]) as Record<Ring, string>;

type ItemProps = Omit<RadioPrimitive.Root.Props, 'className'> & { className?: string | undefined };

/** The stock item unless a V3 / C2 option is picked, then a copy drawn with that option. */
const Item = ({
  checked = CHECKED[0],
  ring = RINGS[0],
  className,
  ...props
}: ItemProps & { checked?: Checked; ring?: Ring }): ReactElement =>
  checked === CHECKED[0] && ring === RINGS[0] ? (
    <RadioGroupItem className={className} {...props} />
  ) : (
    <RadioPrimitive.Root
      data-slot='radio-group-item'
      className={cn(STOCK_ITEM, RING_ITEM[ring], CHECKED_ITEM[checked], className)}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot='radio-group-indicator'
        className='flex size-4 items-center justify-center'
      >
        <span
          className={cn(
            'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full',
            CHECKED_DOT[checked],
          )}
        />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock RadioGroup reads (packages/xyne-ui/src/components/radio-group/index.tsx). */
export const RADIO_GROUP_TOKENS: readonly TokenUse[] = [
  { token: 'input', uses: ['unchecked: ring (1px)'] },
  { token: 'primary', uses: ['checked: disc and border', 'invalid and checked: border'] },
  { token: 'primary-foreground', uses: ['checked: dot'] },
  { token: 'ring', uses: ['focus-visible: border, and ring at 50%'] },
  { token: 'destructive', uses: ['aria-invalid: border, and ring at 20%'] },
  {
    token: 'secondary-foreground',
    uses: [],
    dormant: 'today’s 1.5px ring at 50% (C2 option)',
  },
  { token: 'foreground', uses: [], dormant: 'V3 options (c) and (d): the checked disc' },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const noop = (): void => undefined;

/** A row the way the plan's wrapper draws it: Label + item, today's 12px gap and 14/400 text. */
const Row = ({
  value,
  children,
  checked = CHECKED[1],
  ring = RINGS[2],
}: {
  value: string;
  children: ReactNode;
  checked?: Checked;
  ring?: Ring;
}): ReactElement => (
  <Label className='gap-3 font-normal'>
    <Item value={value} checked={checked} ring={ring} />
    {children}
  </Label>
);

const SDLC_CARD =
  'flex cursor-pointer gap-2.5 rounded-[10px] border-[1.5px] px-3 py-2.5 transition-colors';
const HAND_CARD =
  'flex min-h-[58px] flex-col items-start justify-center gap-0.5 rounded-lg border-2 px-3 py-2 text-left transition-colors';
const TRACK =
  'relative inline-flex h-7 items-center rounded-lg bg-muted p-[3px] text-muted-foreground';
const SEG_ON =
  'flex h-full items-center rounded-md bg-background px-2.5 text-[0.8rem] font-medium text-foreground shadow-sm';
const SEG_OFF = 'flex h-full items-center px-2.5 text-[0.8rem] font-medium text-muted-foreground';

const Segmented = ({ options, on }: { options: string[]; on: string }): ReactElement => (
  <span className={TRACK}>
    {options.map(o => (
      <span key={o} className={o === on ? SEG_ON : SEG_OFF}>
        {o}
      </span>
    ))}
  </span>
);

const SWATCHES = [
  ['Coral', '#F2735B'],
  ['Amber', '#F2B84B'],
  ['Green', '#5BB98C'],
  ['Blue', '#4C8DF6'],
  ['Violet', '#8E6CEF'],
] as const;

export const LOOKS: readonly Look[] = [
  {
    id: 'list',
    name: 'Round radio list',
    where:
      'ui/RadioGroup · 9 rows + 1 SDLC card, batch 1 · e.g. AddChannelForm:1695 Public / Private',
    today: (
      <DashRadioGroup
        value='pg-rg-public'
        onChange={noop}
        name='pg-rg-today'
        label='Channel Visibility'
      >
        <Radio value='pg-rg-public' subtext='Anyone in the workspace can join'>
          Public
        </Radio>
        <Radio value='pg-rg-private'>Private</Radio>
      </DashRadioGroup>
    ),
    planned: (
      <RadioGroup defaultValue='public' className='gap-3' aria-label='Channel Visibility'>
        <Row value='public'>Public</Row>
        <Row value='private'>Private</Row>
      </RadioGroup>
    ),
    mapping:
      "wrapper keeps its API: <RadioGroup> root + <Label className='font-normal gap-3'><RadioGroupItem />…</Label>; caption → aria-labelledby",
    note: 'Drawn with today’s ring and dot, which the plan keeps until V3 is decided.',
    undecided: true,
  },
  {
    id: 'cards',
    name: 'Option cards → RadioCard',
    where:
      '22 rows, batch 4 · SdlcReleaseConfigDialog:419 (real radios), DlMemberSyncDialog:214 (hand-built), CreateDashboardModal:125 (aria-pressed)',
    today: (
      <div className='grid w-80 grid-cols-2 gap-2'>
        <span className={cn(SDLC_CARD, 'border-primary bg-primary/5')}>
          <span className='mt-px size-4 shrink-0 rounded-full border-[1.5px] border-primary' />
          <span className='text-[13.5px] font-semibold text-foreground'>Commit range</span>
        </span>
        <span className={cn(SDLC_CARD, 'border-border')}>
          <span className='mt-px size-4 shrink-0 rounded-full border border-foreground/25' />
          <span className='text-[13.5px] font-semibold text-foreground'>Version</span>
        </span>
        <span className={cn(HAND_CARD, 'border-primary bg-primary/10 text-primary')}>
          <span className='text-sm font-medium'>Last 30 days</span>
        </span>
        <span className={cn(HAND_CARD, 'border-border text-foreground')}>
          <span className='text-sm font-medium'>3 months</span>
        </span>
      </div>
    ),
    planned: (
      <RadioGroup defaultValue='range' className='grid w-80 grid-cols-2 gap-2' aria-label='Range'>
        {[
          ['range', 'Commit range'],
          ['version', 'Version'],
        ].map(([v, t]) => (
          <Label
            key={v}
            className='items-start rounded-[10px] border p-3 font-normal has-data-checked:border-primary has-data-checked:bg-primary/5'
          >
            <Item value={v as string} checked={CHECKED[1]} ring={RINGS[2]} />
            <span className='text-[13.5px] font-semibold'>{t}</span>
          </Label>
        ))}
      </RadioGroup>
    ),
    mapping:
      "<RadioCard value title description? icon? indicator='radio'|'none'|'check' /> inside RadioGroup",
    note: 'Card colour is C3 (primary border + 5% tint drawn here as one option). No nested buttons: Merge’s remove moves outside.',
    undecided: true,
  },
  {
    id: 'segmented',
    name: 'Enclosed segmented',
    where:
      'SegmentedToggle · 9 form rows of 15 uses, batch 5 · e.g. WorkspaceInviteDialog:111 · also analytics granularity, sidebar RSVP',
    today: (
      <SegmentedToggle
        options={[
          { value: 'member', label: 'Member' },
          { value: 'admin', label: 'Admin' },
        ]}
        value='member'
        onChange={noop}
        trackCategory='ComponentsPlayground'
      />
    ),
    planned: <Segmented options={['Member', 'Admin']} on='Member' />,
    mapping:
      "<SegmentedRadioGroup options value onChange variant='enclosed' size='sm' /> on ToggleGroup’s recipe (Radio.Root render={<button/>})",
    note: 'Blocked on the ToggleGroup recipe (D1/D2). Checked look is C4: the background pill drawn here, or the accent fill.',
    undecided: true,
  },
  {
    id: 'bordered',
    name: 'Bordered segmented',
    where:
      '6 rows · ShareCollectionModal:634 Viewer / Editor / Owner · CalendarCallPopup:923 RSVP · SystemPalette:40 · StageFormFields:224',
    today: (
      <div className='flex flex-col gap-2'>
        <span className='flex gap-1'>
          <span className='rounded-md bg-muted-foreground px-3 py-1.5 text-xs font-medium text-background'>
            Viewer
          </span>
          {['Editor', 'Owner'].map(o => (
            <span
              key={o}
              className='rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground'
            >
              {o}
            </span>
          ))}
        </span>
        <span className='flex gap-1'>
          <span className='rounded-full border border-action-primary bg-action-primary px-3 py-1 text-xs font-medium text-action-primary-foreground'>
            Yes
          </span>
          <span className='rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground'>
            No
          </span>
          <span className='rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground'>
            Maybe
          </span>
        </span>
        <span className='flex gap-1'>
          <span className='rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground'>
            Yes
          </span>
          <span className='rounded-full border border-border px-3 py-1 text-xs font-medium text-foreground'>
            No
          </span>
          <span className='rounded-full border border-amber-500 bg-amber-500 px-3 py-1 text-xs font-medium text-white'>
            Maybe
          </span>
        </span>
      </div>
    ),
    planned: <Segmented options={['Viewer', 'Editor', 'Owner']} on='Viewer' />,
    mapping: 'move to the enclosed SegmentedRadioGroup (D-C)',
    note: 'C4 also decides whether RSVP keeps its green / red / amber.',
    undecided: true,
  },
  {
    id: 'swatches',
    name: 'Swatches',
    where: '2 rows, batch 7 · AgentColorRow:18 (13 colours), BackgroundPicker:131',
    today: (
      <span className='flex items-center gap-2.5'>
        {SWATCHES.map(([name, hex], i) => (
          <span
            key={name}
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-full text-white',
              i !== 0 && 'opacity-80',
            )}
            style={{
              backgroundColor: hex,
              ...(i === 0
                ? { boxShadow: `0 0 0 2px hsl(var(--background)), 0 0 0 4px ${hex}66` }
                : {}),
            }}
          >
            {i === 0 && <CheckTickSingle className='size-3 drop-shadow-xs' aria-hidden />}
          </span>
        ))}
      </span>
    ),
    planned: <span className='text-muted-foreground'>Same look, as Base UI radios via render</span>,
    mapping: 'Radio.Root render={<span …/>} per colour; aria names “Coral”, not “Color #F2735B”',
    note: 'The upload tile moves outside the group.',
  },
  {
    id: 'chips',
    name: 'Chip rows',
    where:
      'ExportChatDialog:83 (batch 7) · QueryDashboardScreen:875 hour / day / week / month (→ enclosed segmented)',
    today: (
      <div className='flex flex-col gap-2'>
        <span className='flex gap-1.5'>
          <span className='rounded-full border border-foreground bg-foreground px-3 py-1 text-sm text-background'>
            Markdown
          </span>
          <span className='rounded-full border border-border px-3 py-1 text-sm text-foreground'>
            PDF
          </span>
        </span>
        <span className='flex gap-1'>
          {['hour', 'day', 'week', 'month'].map(o => (
            <span
              key={o}
              className={cn(
                'rounded-full px-2 py-0.5 text-[10px] capitalize',
                o === 'day'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {o}
            </span>
          ))}
        </span>
      </div>
    ),
    planned: (
      <div className='flex flex-col gap-2'>
        <Segmented options={['Markdown', 'PDF']} on='Markdown' />
        <Segmented options={['Hour', 'Day', 'Week', 'Month']} on='Day' />
      </div>
    ),
    mapping: 'a small segmented or chip radio row (Export); analytics → SegmentedRadioGroup',
    undecided: true,
  },
  {
    id: 'native',
    name: 'Native radios',
    where:
      '6 rows, batch 2 · flowUI RadioNode:31 · BoardRolesConfigScreen:130 · release wizard (dead, delete)',
    today: (
      <div className='flex flex-col gap-2'>
        {['Approve', 'Reject'].map((o, i) => (
          <label key={o} className='flex cursor-pointer items-center space-x-2'>
            <input
              type='radio'
              name='pg-rg-native'
              defaultChecked={i === 0}
              className='h-4 w-4 border-border text-primary focus:ring-ring'
              data-track-category='ComponentsPlayground'
              data-track-name='Native radio look'
            />
            <span className='text-sm text-foreground'>{o}</span>
          </label>
        ))}
        <label className='flex cursor-pointer items-center gap-1 text-xs font-medium text-[#185FA5] select-none'>
          <input
            type='radio'
            name='pg-rg-native-board'
            defaultChecked
            className='cursor-pointer accent-[#185FA5]'
            data-track-category='ComponentsPlayground'
            data-track-name='Native radio look'
          />
          Primary
        </label>
      </div>
    ),
    planned: (
      <RadioGroup defaultValue='approve' className='gap-3' aria-label='Decision'>
        <Row value='approve'>Approve</Row>
        <Row value='reject'>Reject</Row>
      </RadioGroup>
    ),
    mapping:
      'onto ui/RadioGroup; RadioNode keeps its orientation; board roles: one group over the table body',
    note: 'text-primary has no effect on a native radio, so it’s Chrome blue today.',
    undecided: true,
  },
  {
    id: 'selects',
    name: 'Small selects → inline radios (D5)',
    where: '17 rows, batch 6 · e.g. MakeCallStepForm:100 Audio / Video',
    today: (
      <span className='flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap'>
        Audio <span className='text-muted-foreground'>▾</span>
      </span>
    ),
    planned: (
      <RadioGroup defaultValue='audio' className='flex w-auto gap-4' aria-label='Call type'>
        <Row value='audio'>Audio</Row>
        <Row value='video'>Video</Row>
      </RadioGroup>
    ),
    mapping: '10 → radio list, 2 → cards, 2 → segmented, 2 stay Select, 1 dropped (dead)',
    note: 'Approved per row. Batch 6 lists desk metrics access as segmented, contradicting “stays Select”.',
    undecided: true,
  },
];

// ---- Open decisions -----------------------------------------------------------------------------

const Sample = ({ checked, ring = RINGS[0] }: { checked: Checked; ring?: Ring }): ReactElement => (
  <RadioGroup defaultValue='a' className='flex w-auto gap-3' aria-label={checked}>
    <Item value='a' checked={checked} ring={ring} aria-label='checked' />
    <Item value='b' checked={checked} ring={ring} aria-label='unchecked' />
  </RadioGroup>
);

export const DECISIONS: readonly Decision[] = [
  {
    title: 'V3 · Checked radio',
    activeColor: true,
    detail: 'Contrast of the checked mark against the page in brackets.',
    options: [
      {
        label: '(a) Today: primary ring, 8px primary dot (2.8:1)',
        preview: <Sample checked={CHECKED[1]} />,
      },
      {
        label: '(b) Stock: primary disc, white dot, no edit (2.8:1)',
        preview: <Sample checked={CHECKED[0]} />,
      },
      {
        label: '(c) Figma: foreground/80 disc, 4px dot (8.2:1)',
        preview: <Sample checked={CHECKED[2]} />,
      },
      { label: '(d) foreground disc, 8px dot (15.8:1)', preview: <Sample checked={CHECKED[3]} /> },
    ],
  },
  {
    title: 'C2 · Unchecked ring',
    detail: 'Only today’s ring passes 3:1 against the page.',
    options: [
      {
        label: 'Stock 1px input (1.27:1)',
        preview: <Sample checked={CHECKED[0]} ring={RINGS[0]} />,
      },
      {
        label: 'foreground/25, SDLC cards (1.7:1)',
        preview: <Sample checked={CHECKED[0]} ring={RINGS[1]} />,
      },
      {
        label: 'Today’s 1.5px secondary-foreground/50 (3.4:1)',
        preview: <Sample checked={CHECKED[0]} ring={RINGS[2]} />,
      },
    ],
  },
  {
    title: 'C3 · RadioCard selected',
    activeColor: true,
    options: [
      {
        label: 'primary border + 5% tint (most cards)',
        preview: (
          <span className='rounded-[10px] border border-primary bg-primary/5 px-3 py-2 text-xs'>
            Selected
          </span>
        ),
      },
      {
        label: 'foreground border (Figma, Claw)',
        preview: (
          <span className='rounded-[10px] border border-foreground px-3 py-2 text-xs'>
            Selected
          </span>
        ),
      },
      {
        label: 'blue-500 (screen share)',
        preview: (
          <span className='rounded-[10px] border border-blue-500 px-3 py-2 text-xs'>Selected</span>
        ),
      },
    ],
  },
  {
    title: 'C4 · Segmented checked',
    activeColor: true,
    detail: 'Follows ToggleGroup V4. Also: keep or drop RSVP’s green / red / amber.',
    options: [
      {
        label: 'background pill on a muted track',
        preview: <Segmented options={['Member', 'Admin']} on='Member' />,
      },
      {
        label: 'soft accent fill',
        preview: (
          <span className='inline-flex h-7 items-center gap-0.5 rounded-lg p-[3px]'>
            <span className='flex h-full items-center rounded-md bg-accent px-2.5 text-[0.8rem] font-medium text-accent-foreground'>
              Member
            </span>
            <span className={SEG_OFF}>Admin</span>
          </span>
        ),
      },
    ],
  },
  {
    title: 'D-A · Analytics',
    options: [
      {
        label:
          'Track on the row; skip [data-slot=radio-group-item]; one CHANGE {value} per pick (recommended)',
      },
    ],
  },
  {
    title: 'D-B · Hand-built button rows',
    options: [
      {
        label:
          'Compact RadioCard for the 4 two-column notification rows; round radios for Summary templates, SDLC credential, Custom field, design scope (recommended)',
      },
    ],
  },
  {
    title: 'D-C · Bordered segmented',
    options: [
      { label: 'Move to the enclosed recipe (recommended)' },
      { label: 'Keep a bordered variant' },
    ],
  },
  {
    title: 'D-D · Lists that may grow',
    options: [
      {
        label:
          'Call duration stays buttons; purge source, subagent template, SDLC credential → RadioCards, listbox if they grow (recommended)',
      },
    ],
  },
  {
    title: 'D5 · Small selects',
    options: [{ label: 'Move 14, keep 2, drop 1 (recommended)' }, { label: 'Keep them as Select' }],
  },
  {
    title: 'D-E · Spacing and weight',
    options: [
      { label: 'Keep 12px gaps and 14/400 labels in the wrapper (recommended)' },
      { label: 'Stock gap-2 and Label 500' },
    ],
  },
  {
    title: 'D-F · Dead rows',
    options: [{ label: 'Delete them; share one tracking-mode group (recommended)' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const root = [
    s.value === 'none' ? 'value={null}' : `value='${s.value}'`,
    'onValueChange={setValue}',
    s.disabled && 'disabled',
    s.readOnly && 'readOnly',
    s.required && 'required',
    cn(LAYOUT_CLASS[s.layout], s.className) &&
      `className='${cn(LAYOUT_CLASS[s.layout], s.className)}'`,
  ].filter(Boolean);
  const lines = [
    "import { Label } from '@xyne/ui/components/label';",
    "import { RadioGroup, RadioGroupItem } from '@xyne/ui/components/radio-group';",
    '',
    `<RadioGroup ${root.join(' ')}>`,
    ...OPTIONS.map(
      (o, i) =>
        `  <Label><RadioGroupItem value='${o.value}'${s.itemDisabled && i === 2 ? ' disabled' : ''}${s.invalid ? ' aria-invalid' : ''} />${o.label}</Label>`,
    ),
    '</RadioGroup>',
  ];
  if (s.checked !== CHECKED[0] || s.ring !== RINGS[0])
    lines.push('', `// Previewing open colour options, not decided: ${s.checked} · ${s.ring}`);
  return lines.join('\n');
};

export const RadioGroupPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='RadioGroup' tokens={RADIO_GROUP_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova RadioGroup on Base UI: a <code>grid w-full gap-2</code> root and 16px
      items with a 1px <code>input</code> ring, filled with <code>primary</code> and a white dot
      when checked, plus an <code>after:</code> hit area. Today’s ui/RadioGroup (Radix) draws a
      1.5px <code>secondary-foreground/50</code> ring and an 8px primary dot without fill, with 12px
      gaps and 14/400 labels. No package edit is planned unless V3 picks (c) or (d). The segmented
      recipe belongs to the ToggleGroup session. Plan:{' '}
      <code>https://claude.ai/artifact/WLhqyLa83JpPAegpjcrtYL</code>.
    </Note>
  );

  const preview = (
    <RadioGroup
      value={s.value === 'none' ? null : s.value}
      onValueChange={v => set('value', v as Value)}
      disabled={s.disabled}
      readOnly={s.readOnly}
      required={s.required}
      className={cn(LAYOUT_CLASS[s.layout], s.className)}
      aria-label='Visibility'
    >
      {OPTIONS.map((o, i) => (
        <Label key={o.value} className={cn(s.subtext && 'items-start')}>
          <Item
            value={o.value}
            checked={s.checked}
            ring={s.ring}
            disabled={s.itemDisabled && i === 2}
            aria-invalid={s.invalid || undefined}
          />
          {s.subtext ? (
            <span className='flex flex-col gap-1'>
              {o.label}
              <span className='text-xs font-normal text-muted-foreground'>{o.sub}</span>
            </span>
          ) : (
            o.label
          )}
        </Label>
      ))}
    </RadioGroup>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={preview}
      code={toCode(s)}
      dashboardLabel='Dashboard today · @/components/ui/RadioGroup, same value'
      dashboardPreview={
        <DashRadioGroup
          value={s.value === 'none' ? '' : `pg-rgd-${s.value}`}
          onChange={v => set('value', v.replace('pg-rgd-', '') as Value)}
          name='pg-rgd'
          disabled={s.disabled}
        >
          {OPTIONS.map(o => (
            <Radio
              key={o.value}
              value={`pg-rgd-${o.value}`}
              {...(s.subtext ? { subtext: o.sub } : {})}
            >
              {o.label}
            </Radio>
          ))}
        </DashRadioGroup>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='RadioGroup props'>
            <SelectControl
              label='value'
              value={s.value}
              options={['public', 'private', 'archived', 'none'] as const}
              onChange={v => set('value', v)}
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
            <SelectControl
              label='layout (className)'
              value={s.layout}
              options={LAYOUTS}
              onChange={v => set('layout', v)}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='gap-3'
            />
          </ControlGroup>
          <ControlGroup title='Item props'>
            <ToggleControl
              label='disabled (last item)'
              checked={s.itemDisabled}
              onChange={v => set('itemDisabled', v)}
            />
            <ToggleControl
              label='aria-invalid'
              checked={s.invalid}
              onChange={v => set('invalid', v)}
            />
            <ToggleControl label='subtext' checked={s.subtext} onChange={v => set('subtext', v)} />
          </ControlGroup>
          <ControlGroup title='Open colours, not decided'>
            <SelectControl
              label='checked look (V3)'
              value={s.checked}
              options={CHECKED}
              onChange={v => set('checked', v)}
              hint='Active colour: the user decides'
            />
            <SelectControl
              label='unchecked ring (C2)'
              value={s.ring}
              options={RINGS}
              onChange={v => set('ring', v)}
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
              {(
                [
                  ['unchecked', {}, 'b'],
                  ['checked', {}, 'a'],
                  ['disabled', { disabled: true }, 'b'],
                  ['disabled checked', { disabled: true }, 'a'],
                  ['invalid', {}, 'b'],
                  ['invalid checked', {}, 'a'],
                ] as const
              ).map(([name, p, v]) => (
                <div
                  key={name}
                  className='flex flex-col items-center gap-3 rounded-lg border border-border p-5'
                >
                  <RadioGroup value={v} className='w-auto' aria-label={name}>
                    <Item
                      value='a'
                      checked={s.checked}
                      ring={s.ring}
                      aria-label={name}
                      aria-invalid={name.startsWith('invalid') || undefined}
                      {...p}
                    />
                  </RadioGroup>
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
              description='The plan’s 6 looks (radio list 35, option cards 22, enclosed segmented 22, bordered segmented 6, swatches 2, chip row 1), plus the native radios and the small selects it moves onto them. Today’s column uses the dashboard components or each site’s exact classes; the planned column keeps today’s ring and dot because V3 is open.'
            >
              <LooksTable looks={LOOKS} plannedLabel='On @xyne/ui, as planned' />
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
