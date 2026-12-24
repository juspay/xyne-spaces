import { ReactElement, ReactNode, useState } from 'react';
import { Bold, Italic, Underline } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@xyne/ui/components/toggle-group';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * ToggleGroup playground. Stock @xyne/ui ToggleGroup (Base UI), uncommitted and unedited, with a
 * control for every prop. "Dashboard usage" shows the 9 looks the plan inventoried
 * (https://claude.ai/artifact/8zogKyLW7ASo1p8z4BrZdz). The plan's `enclosed` and `default`
 * variants and the sliding indicator do not exist in the package yet, and nothing is decided
 * (D1–D14, C1–C4), so the stock column shows the closest stock settings only.
 */

const VARIANTS = ['default', 'outline'] as const;
type Variant = (typeof VARIANTS)[number];
const SIZES = ['sm', 'default', 'lg'] as const;
type Size = (typeof SIZES)[number];
const ORIENTATIONS = ['horizontal', 'vertical'] as const;
type Orientation = (typeof ORIENTATIONS)[number];
const FACES = ['text', 'icon'] as const;
type Face = (typeof FACES)[number];

interface Settings {
  multiple: boolean;
  variant: Variant;
  size: Size;
  spacing: string;
  orientation: Orientation;
  disabled: boolean;
  face: Face;
  className: string;
}

const DEFAULTS: Settings = {
  multiple: false,
  variant: 'default',
  size: 'default',
  spacing: '2',
  orientation: 'horizontal',
  disabled: false,
  face: 'text',
  className: '',
};

const num = (v: string): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

const toCode = (s: Settings): string => {
  const props = [
    s.multiple && 'multiple',
    s.variant !== 'default' && `variant='${s.variant}'`,
    s.size !== 'default' && `size='${s.size}'`,
    s.spacing !== '2' && `spacing={${num(s.spacing)}}`,
    s.orientation !== 'horizontal' && `orientation='${s.orientation}'`,
    s.disabled && 'disabled',
    s.className && `className='${s.className}'`,
  ].filter(Boolean);
  const item = (v: string): string =>
    s.face === 'icon'
      ? `  <ToggleGroupItem value='${v}'><Icon /></ToggleGroupItem>`
      : `  <ToggleGroupItem value='${v}'>${v}</ToggleGroupItem>`;
  return [
    "import { ToggleGroup, ToggleGroupItem } from '@xyne/ui/components/toggle-group';",
    '',
    `<ToggleGroup${props.length ? ' ' + props.join(' ') : ''}>`,
    item('bold'),
    item('italic'),
    item('underline'),
    '</ToggleGroup>',
  ].join('\n');
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock ToggleGroup reads: its items are Toggles (packages/xyne-ui/src/components/toggle-group). */
export const TOGGLE_GROUP_TOKENS: readonly TokenUse[] = [
  { token: 'muted', uses: ['item hover fill', 'pressed fill'] },
  { token: 'foreground', uses: ['item hover text'] },
  { token: 'input', uses: ['outline border'] },
  { token: 'ring', uses: ['focus ring'] },
  { token: 'destructive', uses: ['invalid border and ring'] },
  {
    token: 'radius',
    uses: ['sm group corner: an unresolved var(--radius-md) until the --theme() edit'],
  },
];

// ---- Pieces -------------------------------------------------------------------------------------

const OPTIONS = ['Raw', 'Rendered', 'Split'] as const;

const StockGroup = ({
  s,
  items = OPTIONS,
  defaultValue,
}: {
  s?: Partial<Settings>;
  items?: readonly string[];
  defaultValue?: string[];
}): ReactElement => (
  <ToggleGroup
    variant={s?.variant ?? 'default'}
    size={s?.size ?? 'default'}
    spacing={s?.spacing === undefined ? 2 : num(s.spacing)}
    multiple={s?.multiple ?? false}
    defaultValue={defaultValue ?? [items[0] ?? '']}
  >
    {items.map(o => (
      <ToggleGroupItem key={o} value={o}>
        {o}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

const Track = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='inline-flex h-7 items-center rounded-lg bg-muted p-[3px] text-muted-foreground'>
    {children}
  </div>
);

const Seg = ({
  on,
  className,
  children,
}: {
  on?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement => (
  <span
    className={cn(
      'flex h-full cursor-default items-center rounded-md px-2.5 text-[0.8rem] font-medium whitespace-nowrap',
      on ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground',
      className,
    )}
  >
    {children}
  </span>
);

const EnclosedToday = (): ReactElement => {
  const [v, setV] = useState<'raw' | 'rendered' | 'split'>('raw');
  return (
    <SegmentedToggle
      value={v}
      onChange={setV}
      options={[
        { value: 'raw', label: 'Raw' },
        { value: 'rendered', label: 'Rendered' },
        { value: 'split', label: 'Split' },
      ]}
    />
  );
};

// ---- Dashboard usage: the 9 looks ------------------------------------------------------------

const Chip = ({
  on,
  children,
  className,
}: {
  on?: boolean;
  className?: string;
  children: ReactNode;
}): ReactElement => (
  <span
    className={cn(
      'inline-flex h-7 cursor-default items-center rounded-full border px-3 text-xs',
      on ? 'border-primary/30 bg-primary/10 text-primary' : 'border-input text-muted-foreground',
      className,
    )}
  >
    {children}
  </span>
);

export const LOOKS: Look[] = [
  {
    id: 'enclosed',
    name: '1 · Enclosed track',
    where:
      '19 rows: SegmentedToggle or Tabs enclosed: a muted track with a white pill (the real component)',
    today: <EnclosedToday />,
    planned: <StockGroup />,
    mapping: '<ToggleGroup variant="enclosed"> (proposed; not in the package)',
    note: 'Already the target look. The stock group has no track and no sliding pill: a proposed variant plus indicator.',
  },
  {
    id: 'soft',
    name: '2 · Soft pill',
    where: '7 rows: Tabs default, no track, accent fill on the active item',
    today: (
      <div className='inline-flex items-center gap-1'>
        {OPTIONS.map((o, i) => (
          <Seg key={o} on={i === 0} className={i === 0 ? 'bg-accent shadow-none' : ''}>
            {o}
          </Seg>
        ))}
      </div>
    ),
    planned: <StockGroup s={{ spacing: '1' }} />,
    mapping: '<ToggleGroup variant="default"> (proposed)',
    note: 'Moves with no pixel change in the plan.',
  },
  {
    id: 'line',
    name: '3 · Underline',
    where: '1 row: Tabs line',
    today: (
      <div className='inline-flex items-center gap-3 border-b border-border'>
        {OPTIONS.map((o, i) => (
          <span
            key={o}
            className={cn(
              'cursor-default border-b-2 pb-1 text-sm',
              i === 0
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground',
            )}
          >
            {o}
          </span>
        ))}
      </div>
    ),
    planned: <StockGroup />,
    mapping: 'No line variant (D1): this row changes look (D8, C3)',
  },
  {
    id: 'track',
    name: '4 · Hand-built track',
    where: '8 rows: a track plus a raised or tinted pill, with its own sizes and radii',
    today: (
      <Track>
        <Seg on>Day</Seg>
        <Seg>Week</Seg>
        <Seg>Month</Seg>
      </Track>
    ),
    planned: <StockGroup items={['Day', 'Week', 'Month']} />,
    mapping: '<ToggleGroup variant="enclosed"> (proposed)',
  },
  {
    id: 'joined',
    name: '5 · Joined segments',
    where:
      '9 rows: bordered box, segments butted together; active is a tint, an inverted fill or a brand fill',
    today: (
      <div className='inline-flex h-8 overflow-hidden rounded-md border border-input'>
        {OPTIONS.map((o, i) => (
          <span
            key={o}
            className={cn(
              'flex cursor-default items-center px-3 text-xs',
              i > 0 && 'border-l border-input',
              i === 0 ? 'bg-foreground text-background' : 'text-muted-foreground',
            )}
          >
            {o}
          </span>
        ))}
      </div>
    ),
    planned: <StockGroup s={{ variant: 'outline', spacing: '0' }} />,
    mapping: 'Stock outline with spacing 0 is the joined look; the plan targets enclosed (D6)',
  },
  {
    id: 'chips',
    name: '6 · Chip rows',
    where: '6 rows: separate pills or bordered buttons, one on at a time, filtering a list',
    today: (
      <div className='flex gap-2'>
        <Chip on>All</Chip>
        <Chip>Open</Chip>
        <Chip>Done</Chip>
      </div>
    ),
    planned: <StockGroup items={['All', 'Open', 'Done']} s={{ variant: 'outline' }} />,
    mapping: 'Target: default soft pill (D7)',
  },
  {
    id: 'tools',
    name: '7 · Tools and colour swatches',
    where: '5 rows: pen icons, colour swatches, layout thumbnails: the look is the content',
    today: (
      <div className='flex gap-2'>
        {['bg-red-500', 'bg-amber-500', 'bg-blue-500'].map((c, i) => (
          <span
            key={c}
            className={cn(
              'size-6 cursor-default rounded-full',
              c,
              i === 0 && 'ring-2 ring-foreground ring-offset-2',
            )}
          />
        ))}
      </div>
    ),
    planned: (
      <ToggleGroup defaultValue={['b']} aria-label='Format'>
        <ToggleGroupItem value='b' aria-label='Bold'>
          <Bold />
        </ToggleGroupItem>
        <ToggleGroupItem value='i' aria-label='Italic'>
          <Italic />
        </ToggleGroupItem>
        <ToggleGroupItem value='u' aria-label='Underline'>
          <Underline />
        </ToggleGroupItem>
      </ToggleGroup>
    ),
    mapping: 'ToggleGroup, the host keeping its own item classes (D9)',
  },
  {
    id: 'select',
    name: '8 · Small selects',
    where: '5 rows: two or three short options hidden in a select',
    today: (
      <span className='inline-flex h-7 cursor-default items-center gap-1 rounded-md border border-input px-2 text-xs'>
        Raw <span className='text-muted-foreground'>▾</span>
      </span>
    ),
    planned: <StockGroup s={{ size: 'sm' }} />,
    mapping: 'Target: enclosed sm, all options visible',
  },
  {
    id: 'multi',
    name: '9 · Multiple-choice chips',
    where: '9 rows: several on at once (weekday pickers, search modes, list filters, tags)',
    today: (
      <div className='flex gap-2'>
        <Chip on>Mon</Chip>
        <Chip>Tue</Chip>
        <Chip on>Wed</Chip>
      </div>
    ),
    planned: (
      <StockGroup
        items={['Mon', 'Tue', 'Wed']}
        s={{ multiple: true, variant: 'outline' }}
        defaultValue={['Mon', 'Wed']}
      />
    ),
    mapping: '<ToggleGroup multiple> through a new ToggleChips wrapper (D4); the on look is C2',
  },
];

// ---- Proposed decisions ---------------------------------------------------------------------------

export const DECISIONS: Decision[] = [
  {
    title: 'Plan: package variants and indicator — proposed',
    detail:
      'The plan gives ToggleGroup two variants, enclosed and default, both using the Tabs recipe, plus a sliding indicator; sizes come from Toggle’s scale (xs to xl); outline stays stock for multiple-choice chips. All of it waits on D1–D14 and C1–C4.',
    options: [
      { label: 'Stock today: default and outline', preview: <StockGroup /> },
      { label: 'enclosed (proposed): the Tabs enclosed recipe', preview: <EnclosedToday /> },
    ],
  },
  {
    title: 'C1–C4 · Colours',
    activeColor: true,
    detail:
      'Open: active colours (the on look, the line variant, multiple-choice chips). The user decides; options will be drawn when the plan proposes them.',
    options: [{ label: 'Not decided' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const ToggleGroupPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='ToggleGroup' tokens={TOGGLE_GROUP_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova ToggleGroup on Base UI: items are Toggles, so variant and size come
      from Toggle; <code>spacing</code> (default 2) sets the gap and <code>0</code> joins the items;{' '}
      <code>multiple</code> allows several on at once. The <code>sm</code> corner reads{' '}
      <code>var(--radius-md)</code>, which renders square until the <code>--theme()</code> edit
      lands. Plan: <code>https://claude.ai/artifact/8zogKyLW7ASo1p8z4BrZdz</code>. The looks are
      from the plan’s inventory; the stock column shows the closest stock settings.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex min-h-[120px] items-center justify-center'>
          <ToggleGroup
            key={`${s.multiple}`}
            multiple={s.multiple}
            variant={s.variant}
            size={s.size}
            spacing={num(s.spacing)}
            orientation={s.orientation}
            disabled={s.disabled}
            defaultValue={['bold']}
            aria-label='Format'
            className={s.className}
          >
            {(
              [
                ['bold', 'Bold', Bold],
                ['italic', 'Italic', Italic],
                ['underline', 'Underline', Underline],
              ] as const
            ).map(([v, label, Icon]) => (
              <ToggleGroupItem key={v} value={v} aria-label={label}>
                {s.face === 'icon' ? <Icon /> : label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · the 9 looks'
      dashboardPreview={
        <div className='flex min-h-[120px] items-center justify-center'>
          <EnclosedToday />
        </div>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='ToggleGroup props'>
            <ToggleControl
              label='multiple'
              checked={s.multiple}
              onChange={v => set('multiple', v)}
            />
            <SelectControl
              label='variant'
              value={s.variant}
              options={VARIANTS}
              onChange={v => set('variant', v)}
            />
            <SelectControl
              label='size'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
            />
            <TextControl label='spacing' value={s.spacing} onChange={v => set('spacing', v)} mono />
            <SelectControl
              label='orientation'
              value={s.orientation}
              options={ORIENTATIONS}
              onChange={v => set('orientation', v)}
            />
            <ToggleControl
              label='disabled'
              checked={s.disabled}
              onChange={v => set('disabled', v)}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
            />
          </ControlGroup>
          <ControlGroup title='Items'>
            <SelectControl
              label='face'
              value={s.face}
              options={FACES}
              onChange={v => set('face', v)}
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
              title='Today’s toggle-group looks, from the plan'
              description='9 looks. Look 1 is the real SegmentedToggle; the rest are drawn from the inventory’s descriptions, so their sizes are approximate. The stock column shows the closest stock settings, not the proposed variants.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui ToggleGroup' />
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
