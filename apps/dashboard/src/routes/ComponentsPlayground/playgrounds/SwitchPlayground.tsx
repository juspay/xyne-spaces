import { ReactElement, ReactNode, useState } from 'react';
import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import { Checkbox } from '@xyne/ui/components/checkbox';
import { Label } from '@xyne/ui/components/label';
import { Switch } from '@xyne/ui/components/switch';
import { Toggle } from '@xyne/ui/components/toggle';
import { Checkbox as DashCheckbox } from '@/components/ui/Checkbox/Checkbox';
import { Switch as DashSwitch } from '@/components/ui/Switch';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Switch playground. Stock @xyne/ui Switch (Base UI) with a control for every prop. With
 * "Dashboard usage" on, today's ui/Switch sits next to it and the sections show the plan's
 * inventory of switch looks (https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn). Nothing about
 * size or colour is decided yet (V1), so those options stay off by default.
 */

const SIZES = ['default', 'sm'] as const;
type Size = (typeof SIZES)[number];

const ON_COLOURS = ['primary (stock)', 'foreground/80 (Figma)'] as const;
type OnColour = (typeof ON_COLOURS)[number];
const OFF_COLOURS = ['input (stock)', 'muted (today)'] as const;
type OffColour = (typeof OFF_COLOURS)[number];

interface Settings {
  checked: boolean;
  size: Size;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  invalid: boolean;
  label: string;
  className: string;
  dashVariant: 'default' | 'desk';
  on: OnColour;
  off: OffColour;
  lg: boolean;
}

const DEFAULTS: Settings = {
  checked: true,
  size: 'default',
  disabled: false,
  readOnly: false,
  required: false,
  invalid: false,
  label: 'Email me',
  className: '',
  dashVariant: 'default',
  on: 'primary (stock)',
  off: 'input (stock)',
  lg: false,
};

const colourClasses = (s: Pick<Settings, 'on' | 'off'>): string =>
  cn(
    s.on.startsWith('foreground') && 'data-checked:bg-foreground/80',
    s.off.startsWith('muted') && 'data-unchecked:bg-muted',
  );

const noop = (): void => undefined;

/** Reads the track and thumb of the first switch inside. */
const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, m] = useMeasured(
    el => {
      const r = el.getBoundingClientRect();
      const thumb = el.firstElementChild as HTMLElement | null;
      const t = thumb?.getBoundingClientRect();
      return `${px(r.width)} × ${px(r.height)} track${t ? ` · ${px(t.width)} thumb` : ''}`;
    },
    root => root.querySelector<HTMLElement>('[data-slot=switch], [role=switch]'),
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

// ---- The proposed lg size (V1 alternative), not landed --------------------------------------------

// Stock root and thumb classes, copied from packages/xyne-ui/src/components/switch/index.tsx
const STOCK_ROOT =
  // eslint-disable-next-line local-rules/no-slow-tailwind-classes -- verbatim copy of the package
  'peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-all outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50';
const STOCK_THUMB =
  'pointer-events-none block rounded-full bg-background ring-0 transition-transform group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:translate-x-[calc(100%-2px)] dark:data-checked:bg-primary-foreground group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0 dark:data-unchecked:bg-foreground';
// The "Xyne size edit" the plan sketches if V1 keeps 36×20 (no exact classes in the plan)
const LG_ROOT = 'data-[size=lg]:h-5 data-[size=lg]:w-9';
const LG_THUMB =
  'group-data-[size=lg]/switch:size-4 group-data-[size=lg]/switch:data-checked:translate-x-[18px] group-data-[size=lg]/switch:data-unchecked:translate-x-0';

type SwitchProps = Omit<SwitchPrimitive.Root.Props, 'className'> & {
  className?: string | undefined;
};

const LgSwitch = ({ className, ...props }: SwitchProps): ReactElement => (
  <SwitchPrimitive.Root
    data-slot='switch'
    data-size='lg'
    className={cn(STOCK_ROOT, LG_ROOT, className)}
    {...props}
  >
    <SwitchPrimitive.Thumb data-slot='switch-thumb' className={cn(STOCK_THUMB, LG_THUMB)} />
  </SwitchPrimitive.Root>
);

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Switch reads (packages/xyne-ui/src/components/switch/index.tsx). */
export const SWITCH_TOKENS: readonly TokenUse[] = [
  { token: 'primary', uses: ['on: track'] },
  { token: 'input', uses: ['off: track'] },
  { token: 'background', uses: ['thumb'] },
  { token: 'ring', uses: ['focus-visible: border, and ring at 50%'] },
  { token: 'destructive', uses: ['aria-invalid: border, and ring at 20%'] },
  {
    token: 'primary-foreground',
    uses: [],
    dormant: 'dark: checked thumb (the dashboard never sets .dark)',
  },
  { token: 'desk-accent', uses: [], dormant: "wrapper variant='desk': on track" },
  { token: 'desk-switch-off', uses: [], dormant: "wrapper variant='desk': off track" },
  { token: 'muted', uses: [], dormant: 'today’s off track; V1 proposes stock input instead' },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const DESK = 'data-checked:bg-desk-accent data-unchecked:bg-desk-switch-off';

/** A hand-built track and thumb, drawn in its "on" or "off" state with the site's classes. */
const Drawn = ({ track, thumb }: { track: string; thumb: string }): ReactElement => (
  <span className={track}>
    <span className={thumb} />
  </span>
);

const Lbl = ({ children }: { children: ReactNode }): ReactElement => (
  <Label className='gap-3 font-normal'>{children}</Label>
);

// DashboardShareModal:177's exact classes
// eslint-disable-next-line local-rules/no-slow-tailwind-classes -- today's classes, reproduced
const SHARE_TRACK = 'relative h-6 w-12 rounded-full bg-green-500 transition-all duration-200';
const SHARE_THUMB =
  // eslint-disable-next-line local-rules/no-slow-tailwind-classes -- today's classes, reproduced
  'absolute top-1 left-7 h-4 w-4 rounded-full bg-background shadow transition-all duration-200';

const LOOKS: readonly Look[] = [
  {
    id: 'default',
    name: 'ui/Switch, default',
    where: '79 sites · e.g. Preferences:462',
    today: (
      <>
        <DashSwitch checked onCheckedChange={noop} label='Email me' id='pg-sw-a' />
        <DashSwitch checked={false} onCheckedChange={noop} aria-label='off' />
        <DashSwitch checked disabled onCheckedChange={noop} aria-label='disabled' />
      </>
    ),
    planned: (
      <>
        <Lbl>
          <Switch defaultChecked />
          Email me
        </Lbl>
        <Switch aria-label='off' />
        <Switch defaultChecked disabled aria-label='disabled' />
      </>
    ),
    mapping:
      '<Switch checked onCheckedChange label /> — call sites unchanged; wrapper renders @xyne/ui Switch',
    note: '36×20 → 32×18.4 and off bg-muted → bg-input (V1). On colour stays primary only until V1 is decided.',
    undecided: true,
  },
  {
    id: 'desk',
    name: 'ui/Switch, desk',
    where: '15 sites · Desk settings · e.g. InboxTab:859',
    today: (
      <>
        <DashSwitch checked variant='desk' onCheckedChange={noop} aria-label='desk on' />
        <DashSwitch checked={false} variant='desk' onCheckedChange={noop} aria-label='desk off' />
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked className={DESK} aria-label='desk on' />
        <Switch className={DESK} aria-label='desk off' />
      </>
    ),
    mapping:
      "variant='desk' → className='data-checked:bg-desk-accent data-unchecked:bg-desk-switch-off' + a V1 size",
    note: 'Most are Save-bar sites: group B stays a Switch if D3 is yes; group A becomes Checkbox.',
    undecided: true,
  },
  {
    id: 'radix',
    name: 'Radix switches',
    where:
      'NotificationsTab:102 (×4, 36×20) · ActivityListView:1159 Actionable · :980 Unread (24×14)',
    today: (
      <>
        <Drawn
          track='relative inline-flex h-5 w-9 items-center rounded-full bg-primary transition-colors duration-200'
          thumb='block h-4 w-4 translate-x-4 rounded-full bg-background shadow-xs transition-transform duration-200'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 items-center rounded-full bg-muted transition-colors duration-200'
          thumb='block h-4 w-4 translate-x-0.5 rounded-full bg-background shadow-xs transition-transform duration-200'
        />
        <span className='flex h-7 items-center gap-2 rounded-[10px] px-2 text-sm font-medium text-muted-foreground'>
          <Drawn
            track='relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full bg-sidebar-border'
            thumb='block size-2.5 translate-x-0.5 rounded-full bg-white shadow-xs'
          />
          Unread
        </span>
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked aria-label='notifications on' />
        <Switch aria-label='notifications off' />
        <Toggle size='sm' aria-label='Unread'>
          Unread
        </Toggle>
      </>
    ),
    mapping:
      'NotificationsTab → wrapper Switch; Unread → Toggle (D4); Actionable → DropdownMenuCheckboxItem',
    note: 'Then @radix-ui/react-switch leaves the dashboard.',
    undecided: true,
  },
  {
    id: 'board-blue',
    name: 'Hand-built desk blue',
    where:
      'BoardEditScreen:1860 (28×18) · CustomField:678 (24×14) · ConditionBuilder:500 (32×16) · stage config, form builder (36×20)',
    today: (
      <>
        <span className='flex items-center gap-2'>
          <Drawn
            track='relative h-[18px] w-[28px] shrink-0 rounded-full bg-[#6276BE] transition-colors'
            thumb='absolute top-[3px] left-[3px] h-[12px] w-[12px] translate-x-[10px] rounded-full bg-background transition-transform'
          />
          <span className='text-[13px] leading-[18px] tracking-[-0.2px] text-[#505b62]'>
            Required
          </span>
        </span>
        <Drawn
          track='relative h-3.5 w-6 shrink-0 rounded-full bg-gray-600 transition-colors'
          thumb='absolute top-[2px] left-[2px] h-[10px] w-[10px] rounded-full bg-background transition-transform'
        />
        <Drawn
          track='relative mt-0.5 h-4 w-8 shrink-0 rounded-full border-none bg-[#6276be] p-0 transition-colors'
          thumb='absolute top-0.5 h-3 w-3 translate-x-4 rounded-full bg-white shadow-sm transition-transform'
        />
      </>
    ),
    planned: (
      <>
        <Label className='font-normal'>
          <Checkbox defaultChecked />
          Required
        </Label>
        <Checkbox aria-label='branch field' />
        <Checkbox defaultChecked aria-label='condition' />
      </>
    ),
    mapping: 'D3 group A → <Checkbox />; SlaSettings:245 (36×20) stays a Switch',
    note: 'Off is bg-gray-600 in code. CustomField:482 turns on with bg-xyne-primary-500, not #6276BE.',
  },
  {
    id: 'foreground',
    name: 'Foreground on, border off',
    where: 'BehaviourRows:43 (agent behaviour, 18 rows), ClawSkillDetailV2:78, MemoryManageDialog',
    today: (
      <>
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-foreground transition-colors'
          thumb='inline-block size-4 translate-x-[18px] rounded-full bg-background shadow-xs transition-transform'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-border transition-colors'
          thumb='inline-block size-4 translate-x-0.5 rounded-full bg-background shadow-xs transition-transform'
        />
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked aria-label='on' />
        <Switch aria-label='off' />
      </>
    ),
    mapping: '<Switch /> — on colour waits on V1',
    undecided: true,
  },
  {
    id: 'share',
    name: 'Dashboard share, 48×24',
    where: 'DashboardShareModal:177 (1 site)',
    today: <Drawn track={SHARE_TRACK} thumb={SHARE_THUMB} />,
    planned: <Switch defaultChecked aria-label='share' />,
    mapping: '<Switch /> (plan gives no size)',
    note: 'On is green-500 today; the plan doesn’t mention it.',
    undecided: true,
  },
  {
    id: 'row',
    name: 'Row is the control',
    where: 'ToggleGlyph in BarAddMenu:102, AppPickerDialog:165 (3 sites)',
    today: (
      <span className='flex w-48 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent'>
        Calendar
        <span className='ml-auto'>
          <Drawn
            track='relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-primary p-[3px] transition-colors'
            thumb='inline-block h-3.5 w-3.5 translate-x-4 rounded-full bg-background shadow-xs transition-transform'
          />
        </span>
      </span>
    ),
    planned: (
      <span className='flex w-48 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-foreground hover:bg-accent'>
        Calendar
        <span className='group/switch ml-auto' data-size='default'>
          <span
            className='relative inline-flex h-[18.4px] w-[32px] shrink-0 items-center rounded-full border border-transparent bg-primary'
            data-size='default'
          >
            <span className='block size-4 translate-x-[calc(100%-2px)] rounded-full bg-background' />
          </span>
        </span>
      </span>
    ),
    mapping: 'role=switch stays on the row; the glyph becomes a span reusing the package classes',
  },
  {
    id: 'not-switches',
    name: 'Switch-like, not switches',
    where:
      'Fast mode pill (ComposerControls:136) · composer + menu (:161) · ticket Exact time (DetailSection:22)',
    today: (
      <>
        <span className='inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary px-2.5 text-sm font-medium text-status-pending'>
          ⚡ Fast
        </span>
        <span className='inline-flex h-[18px] w-8 shrink-0 items-center rounded-full bg-foreground/80 p-0.5'>
          <span className='size-3.5 translate-x-3.5 rounded-full bg-background shadow-xs' />
        </span>
        <span className='flex h-[26px] shrink-0 items-center gap-2 rounded-lg px-1.5 text-[12.5px] text-muted-foreground'>
          <Drawn
            track='relative h-4 w-7 shrink-0 rounded-full bg-foreground'
            thumb='absolute top-0.5 left-[14px] h-3 w-3 rounded-full bg-background shadow-[0_1px_2px_rgba(20,22,26,0.25)]'
          />
          Exact time
        </span>
      </>
    ),
    planned: (
      <>
        <Toggle size='sm' defaultPressed aria-label='Fast mode'>
          ⚡ Fast
        </Toggle>
        <span className='text-muted-foreground'>menu check item</span>
        <Toggle size='sm' defaultPressed aria-label='Exact time'>
          Exact time
        </Toggle>
      </>
    ),
    mapping: 'D4: Fast mode and Exact time → Toggle; menu switches → DropdownMenuCheckboxItem',
    undecided: true,
  },
  {
    id: 'checkbox-drawn',
    name: 'Checkbox-drawn instant toggles',
    where:
      'SettingsModal:635 (native sr-only peer, green) · DeskMetrics:2822 · SDLC Knowledge:690, Wiki:385',
    today: (
      <>
        <Drawn
          track='relative h-5 w-9 rounded-full bg-action-primary'
          thumb='absolute top-[2px] left-[2px] h-4 w-4 translate-x-full rounded-full border border-background bg-background'
        />
        <DashCheckbox
          checked
          onChange={noop}
          size='sm'
          label='Include previously created tickets'
        />
        <DashCheckbox checked={false} onChange={noop} label='Show archived' />
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked aria-label='skill' />
        <Lbl>
          <Switch defaultChecked />
          Include previously created tickets
        </Lbl>
        <Lbl>
          <Switch />
          Show archived
        </Lbl>
      </>
    ),
    mapping: 'all → <Switch /> (step 4)',
    note: 'Open conflict: D4 would make Show archived ×2 and the DeskMetrics filter Toggles (Checkbox plan D-C2 agrees).',
    undecided: true,
  },
];

// ---- Open decisions -----------------------------------------------------------------------------

const DECISIONS: readonly Decision[] = [
  {
    title: 'V1 · On colour',
    activeColor: true,
    detail: 'The plan makes no recommendation. Switch it in Settings to compare.',
    options: [
      {
        label: 'Keep primary (no change)',
        preview: <Switch defaultChecked aria-label='primary' />,
      },
      {
        label: 'foreground/80, matches Figma (one class in the wrapper)',
        preview: (
          <Switch
            defaultChecked
            className='data-checked:bg-foreground/80'
            aria-label='foreground'
          />
        ),
      },
      {
        label: 'One colour per surface, as today',
        preview: (
          <>
            <Switch defaultChecked aria-label='primary' />
            <Switch defaultChecked className={DESK} aria-label='desk' />
            <Switch defaultChecked className='data-checked:bg-foreground' aria-label='fg' />
          </>
        ),
      },
    ],
  },
  {
    title: 'V1 · Size',
    options: [
      {
        label: 'Stock default 32×18.4 and sm 24×14, no package edit (recommended)',
        preview: (
          <>
            <Switch defaultChecked aria-label='default' />
            <Switch defaultChecked size='sm' aria-label='sm' />
          </>
        ),
      },
      {
        label: 'Keep 36×20 with an lg package edit',
        preview: <LgSwitch defaultChecked aria-label='lg' />,
      },
    ],
  },
  {
    title: 'V1 · Off colour',
    detail: 'Desk keeps bg-desk-switch-off either way.',
    options: [
      {
        label: 'Stock input (recommended)',
        preview: <Switch aria-label='input' />,
      },
      {
        label: 'Today’s muted',
        preview: <Switch className='data-unchecked:bg-muted' aria-label='muted' />,
      },
    ],
  },
  {
    title: 'D3 · May a switch wait for Save?',
    detail:
      'The Checkbox plan treats D3 as settled (29 + 3 sites become Checkbox); this plan still lists it as yours.',
    options: [
      {
        label:
          'Split: Save-bar settings pages (group B, 14) stay Switch; dialogs, creation forms, one-offs (A, 38) and table rows (C, 3) become Checkbox (recommended)',
      },
      { label: 'Every switch stays a Switch' },
    ],
  },
  {
    title: 'D4 · Filters and view options',
    detail: 'Show archived ×2 and the DeskMetrics filter are an open conflict (Switch vs Toggle).',
    options: [
      {
        label:
          'Never a switch: 10 filters → Toggle, 6 menu switches → menu check items (recommended)',
      },
      { label: 'Leave as Switch' },
    ],
  },
  {
    title: 'Analytics shape',
    options: [
      { label: 'Track in onCheckedChange: SWITCH / name / {toChecked} (recommended)' },
      {
        label:
          'data-track-* on the hidden input: SELECTION_CHANGE {checked} (Checkbox session’s way)',
      },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const cls = cn(colourClasses(s), s.className);
  const props = [
    s.checked ? 'checked' : 'checked={false}',
    'onCheckedChange={setChecked}',
    !s.lg && s.size === 'sm' && "size='sm'",
    s.disabled && 'disabled',
    s.readOnly && 'readOnly',
    s.required && 'required',
    s.invalid && 'aria-invalid',
    cls && `className='${cls}'`,
  ].filter(Boolean);
  const sw = `<Switch ${props.join(' ')} />`;
  const lines = [
    "import { Switch } from '@xyne/ui/components/switch';",
    ...(s.label ? ["import { Label } from '@xyne/ui/components/label';"] : []),
    '',
    ...(s.label
      ? ["<Label className='gap-3 font-normal'>", `  ${sw}`, `  ${s.label}`, '</Label>']
      : [sw]),
  ];
  if (s.lg) lines.push('', "// Previewing the proposed lg size (36×20), not landed: size='lg'");
  return lines.join('\n');
};

export const SwitchPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const props: SwitchProps = {
    checked: s.checked,
    onCheckedChange: c => set('checked', c),
    disabled: s.disabled,
    readOnly: s.readOnly,
    required: s.required,
    className: cn(colourClasses(s), s.className),
  };
  const sw = (ariaLabel?: string): ReactElement =>
    s.lg ? (
      <LgSwitch {...props} aria-label={ariaLabel} aria-invalid={s.invalid || undefined} />
    ) : (
      <Switch
        {...props}
        aria-label={ariaLabel}
        size={s.size}
        aria-invalid={s.invalid || undefined}
      />
    );

  const tokens = <TokensTable component='Switch' tokens={SWITCH_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Switch on Base UI: 32×18.4 (sm 24×14) with a 16px (12px) thumb that
      travels 14px (10px), primary on and input off, an <code>after:</code> hit area 12px wider and
      8px taller, and a grey focus ring. Today’s ui/Switch is 36×20 with a 14px thumb, muted off and
      no ring offset. The dashboard keeps its wrapper API (<code>checked</code>,{' '}
      <code>onCheckedChange</code>, <code>label</code>, <code>variant=&apos;desk&apos;</code>, plus{' '}
      <code>size</code> and <code>data-track-metadata</code>). No package edit unless V1 keeps
      36×20. Plan: <code>https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Measured>
          {s.label ? (
            <Lbl>
              {sw()}
              {s.label}
            </Lbl>
          ) : (
            sw('Switch')
          )}
        </Measured>
      }
      code={toCode(s)}
      dashboardLabel={`Dashboard today · @/components/ui/Switch variant='${s.dashVariant}'`}
      dashboardPreview={
        <Measured>
          {s.label ? (
            <DashSwitch
              checked={s.checked}
              onCheckedChange={c => set('checked', c)}
              disabled={s.disabled}
              variant={s.dashVariant}
              label={s.label}
              id='pg-switch-today'
            />
          ) : (
            <DashSwitch
              checked={s.checked}
              onCheckedChange={c => set('checked', c)}
              disabled={s.disabled}
              variant={s.dashVariant}
              aria-label='Switch'
            />
          )}
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <ToggleControl label='checked' checked={s.checked} onChange={v => set('checked', v)} />
            <SelectControl
              label='size'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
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
              placeholder='data-checked:bg-…'
            />
          </ControlGroup>
          <ControlGroup title='Proposed, not decided (V1)'>
            <SelectControl
              label='on colour'
              value={s.on}
              options={ON_COLOURS}
              onChange={v => set('on', v)}
              hint='Active colour: the user decides'
            />
            <SelectControl
              label='off colour'
              value={s.off}
              options={OFF_COLOURS}
              onChange={v => set('off', v)}
            />
            <ToggleControl
              label='lg 36×20 (package edit)'
              checked={s.lg}
              onChange={v => set('lg', v)}
              hint='Today’s size, if V1 keeps it'
            />
          </ControlGroup>
          {compare && (
            <ControlGroup title='Dashboard Switch'>
              <SelectControl
                label='variant'
                value={s.dashVariant}
                options={['default', 'desk'] as const}
                onChange={v => set('dashVariant', v)}
              />
            </ControlGroup>
          )}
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
                  ['off', {}],
                  ['on', { defaultChecked: true }],
                  ['disabled off', { disabled: true }],
                  ['disabled on', { defaultChecked: true, disabled: true }],
                  ['sm off', { size: 'sm' }],
                  ['sm on', { size: 'sm', defaultChecked: true }],
                  ['invalid', { required: true }],
                  ['read-only on', { defaultChecked: true, readOnly: true }],
                ] as const
              ).map(([name, p]) => (
                <div
                  key={name}
                  className='flex flex-col items-center gap-3 rounded-lg border border-border p-5'
                >
                  <Switch
                    {...p}
                    className={colourClasses(s)}
                    aria-label={name}
                    aria-invalid={name === 'invalid' || undefined}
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
              description='The 9 looks the plan inventories. Today’s column uses ui/Switch, ui/Checkbox or each site’s exact classes (hand-built ones drawn in a fixed state); the planned column is what the plan maps each to. On colour is primary only because V1 is open.'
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
