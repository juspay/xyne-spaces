import { ReactElement, ReactNode, useState } from 'react';
import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import { Label } from '@xyne/ui/components/label';
import { Switch } from '@xyne/ui/components/switch';
import { ToggleGlyph } from '@/components/BarCustomize/ToggleGlyph';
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
 * "Dashboard usage" on, the dashboard's ui/Switch (now a logic-only wrapper over the package
 * Switch) sits next to it and the sections list every switch look: what main drew, and what the
 * sites draw now (https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn). Current to HEAD a1fb4079d3.
 * The size and colour decisions (V1) are ruled: the alternatives stay as off-by-default controls.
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

// ---- The lg size (V1 alternative), not taken --------------------------------------------

// Stock root and thumb classes, copied from packages/xyne-ui/src/components/switch/index.tsx
const STOCK_ROOT =
  // eslint-disable-next-line local-rules/no-slow-tailwind-classes -- verbatim copy of the package
  'peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-all outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50';
const STOCK_THUMB =
  'pointer-events-none block rounded-full bg-background ring-0 transition-transform group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:translate-x-[calc(100%-2px)] dark:data-checked:bg-primary-foreground group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0 dark:data-unchecked:bg-foreground';
// The size edit the plan sketched if V1 kept 36×20: not taken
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
  {
    token: 'desk-accent',
    uses: [],
    dormant: "main’s variant='desk' on track; it draws nothing now",
  },
  {
    token: 'desk-switch-off',
    uses: [],
    dormant: "main’s variant='desk' off track; it draws nothing now",
  },
  { token: 'muted', uses: [], dormant: 'main’s off track; the ruled stock input replaced it' },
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

// DashboardShareModal's classes on main
// eslint-disable-next-line local-rules/no-slow-tailwind-classes -- today's classes, reproduced
const SHARE_TRACK = 'relative h-6 w-12 rounded-full bg-green-500 transition-all duration-200';
const SHARE_THUMB =
  // eslint-disable-next-line local-rules/no-slow-tailwind-classes -- today's classes, reproduced
  'absolute top-1 left-7 h-4 w-4 rounded-full bg-background shadow transition-all duration-200';

// The hand-built board and form switches, left as they are (D3 ruled 22 Dec).
const BOARD_SWITCHES = (
  <>
    <span className='flex items-center gap-2'>
      <Drawn
        track='relative h-[18px] w-[28px] shrink-0 rounded-full bg-[#6276BE] transition-colors'
        thumb='absolute top-[3px] left-[3px] h-[12px] w-[12px] translate-x-[10px] rounded-full bg-background transition-transform'
      />
      <span className='text-[13px] leading-[18px] tracking-[-0.2px] text-[#505b62]'>Required</span>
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
);

// The Fast mode pill and the composer menu switch picture (D4 ruled 22 Dec: left as they are).
const SWITCH_LIKE = (
  <>
    <span className='inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary px-2.5 text-sm font-medium text-status-pending'>
      ⚡ Fast
    </span>
    <span className='inline-flex h-[18px] w-8 shrink-0 items-center rounded-full bg-foreground/80 p-0.5'>
      <span className='size-3.5 translate-x-3.5 rounded-full bg-background shadow-xs' />
    </span>
  </>
);

// The 4 instant checkboxes (H3 ruled 22 Dec: they stay checkboxes).
const INSTANT_CHECKBOXES = (
  <>
    <DashCheckbox checked onChange={noop} size='sm' label='Include active tickets' />
    <DashCheckbox checked={false} onChange={noop} label='Show archived' />
  </>
);

const LOOKS: readonly Look[] = [
  {
    id: 'default',
    name: 'ui/Switch, default',
    where: '80 sites · e.g. Preferences.tsx:459',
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
      '<Switch checked onCheckedChange label /> — call sites unchanged; the wrapper renders @xyne/ui Switch',
    note: '36×20 → 32×18.4 and off bg-muted → bg-input (ruled). On colour is coral primary everywhere (ruled).',
    migrated: 'batch 1',
  },
  {
    id: 'desk',
    name: 'ui/Switch, desk',
    where: '15 sites · Desk settings · e.g. InboxTab.tsx:603',
    today: (
      <>
        <DashSwitch checked variant='desk' onCheckedChange={noop} aria-label='desk on' />
        <DashSwitch checked={false} variant='desk' onCheckedChange={noop} aria-label='desk off' />
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked aria-label='desk on' />
        <Switch aria-label='desk off' />
      </>
    ),
    mapping: "variant='desk' is still accepted and draws nothing: the package look",
    note: 'Desk look ruled 22 Dec: coral on, stock grey off, 32×18.4 (was 28×18 desk blue).',
    migrated: 'batch 1',
  },
  {
    id: 'radix',
    name: 'Radix switches',
    where:
      'NotificationsTab.tsx:126 (×4, 36×20) · ActivityListView.tsx:1149 Actionable · :981 Unread (24×14)',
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
        <Lbl>
          <Switch size='sm' aria-label='Unread' />
          Unread
        </Lbl>
      </>
    ),
    mapping: 'ui/Switch (size sm for Unread); all stay switches (D4 ruled 22 Dec)',
    note: '@radix-ui/react-switch is gone from the dashboard.',
    migrated: 'batch 2',
  },
  {
    id: 'foreground',
    name: 'Foreground on, border off',
    where:
      'BehaviourRows.tsx:63 (22 uses, incl. MemoryManageDialog.tsx:220) · ClawSkillDetailV2.tsx:81',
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
    mapping:
      '<Switch /> through BehaviourToggle (logic only; keeps the read-only On / Off text); coral on',
    migrated: 'batch 3',
  },
  {
    id: 'share',
    name: 'Dashboard share, 48×24',
    where: 'DashboardShareModal.tsx:178 (1 site)',
    today: <Drawn track={SHARE_TRACK} thumb={SHARE_THUMB} />,
    planned: <Switch defaultChecked aria-label='share' />,
    mapping: '<Switch />',
    note: 'The green-500 on colour is now coral; the size is 32×18.4.',
    migrated: 'batch 3',
  },
  {
    id: 'sla',
    name: 'SLA priorities',
    where: 'SlaSettings.tsx:247 (1 site, one switch per priority)',
    today: (
      <>
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent bg-[#6276be] transition-colors'
          thumb='pointer-events-none inline-block h-4 w-4 translate-x-4 rounded-full bg-background shadow-xs transition-transform'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent bg-secondary transition-colors'
          thumb='pointer-events-none inline-block h-4 w-4 translate-x-0 rounded-full bg-background shadow-xs transition-transform'
        />
      </>
    ),
    planned: (
      <>
        <Switch defaultChecked aria-label='SLA on' />
        <Switch aria-label='SLA off' />
      </>
    ),
    mapping: '<Switch trackMetadata={{ priority }} />: same event, same PostHog attribute',
    migrated: 'batch 3',
  },
  {
    id: 'board-blue',
    name: 'Hand-built board and form switches',
    where:
      'BoardEditScreen.tsx:1867 (28×18) · CustomField.tsx:682 (24×14) · ConditionBuilder.tsx:504 (32×16) · BoardStageConfigScreen.tsx:144, FormFieldEditor.tsx:249 (36×20)',
    today: BOARD_SWITCHES,
    planned: BOARD_SWITCHES,
    mapping:
      'Unchanged: still hand-built buttons, not on ui/Switch yet (D3 ruled 22 Dec: they stay switches)',
    note: 'About a dozen sites, left for later. Off is bg-gray-600 in code; CustomField.tsx:486 turns on with bg-xyne-primary-500, not #6276BE.',
  },
  {
    id: 'row',
    name: 'Row is the control',
    where:
      'ToggleGlyph in BarAddMenu.tsx:125, AppPickerDialog.tsx:196, DetailSection.tsx:47 (3 sites)',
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
        <span className='ml-auto'>
          <ToggleGlyph checked />
        </span>
      </span>
    ),
    mapping:
      'role=switch stays on the row; ToggleGlyph is a picture that copies the package classes (ruled 23 Dec: A now, a real Switch in the row later)',
    migrated: 'batch 3',
  },
  {
    id: 'not-switches',
    name: 'Switch-like, not switches',
    where: 'Fast mode pill (ComposerControls.tsx:136) · composer menu switch (:159)',
    today: SWITCH_LIKE,
    planned: SWITCH_LIKE,
    mapping: 'Unchanged (D4 ruled 22 Dec: left as they are)',
  },
  {
    id: 'checkbox-drawn',
    name: 'Instant checkboxes',
    where: 'Xyne AI sidebar skill toggle · Desk metrics include-active · SDLC Show archived (×2)',
    today: INSTANT_CHECKBOXES,
    planned: INSTANT_CHECKBOXES,
    mapping: 'Unchanged (H3 ruled 22 Dec: the 4 instant checkboxes stay checkboxes)',
  },
];

// ---- Decisions ----------------------------------------------------------------------------------

const DECISIONS: readonly Decision[] = [
  {
    title: 'V1 · On colour',
    activeColor: true,
    state: 'ruled',
    picked: 'Coral (primary) everywhere',
    options: [
      {
        label: 'Coral (primary) everywhere',
        preview: <Switch defaultChecked aria-label='primary' />,
      },
      {
        label: 'foreground/80, matches Figma',
        preview: (
          <Switch
            defaultChecked
            className='data-checked:bg-foreground/80'
            aria-label='foreground'
          />
        ),
        note: 'Not taken.',
      },
    ],
  },
  {
    title: 'V1 · Size and off colour',
    state: 'ruled',
    picked: 'Stock default 32×18.4 and sm 24×14, stock input off',
    detail: 'sm only where a site is that small.',
    options: [
      {
        label: 'Stock default 32×18.4 and sm 24×14, stock input off',
        preview: (
          <>
            <Switch defaultChecked aria-label='default' />
            <Switch defaultChecked size='sm' aria-label='sm' />
            <Switch aria-label='off' />
          </>
        ),
      },
      {
        label: 'Keep 36×20 with an lg package edit',
        preview: <LgSwitch defaultChecked aria-label='lg' />,
        note: 'Not taken.',
      },
      {
        label: 'Today’s muted off',
        preview: <Switch className='data-unchecked:bg-muted' aria-label='muted' />,
        note: 'Not taken.',
      },
    ],
  },
  {
    title: 'Desk look',
    state: 'ruled',
    picked: 'Package look',
    detail: 'Ruled 22 Dec.',
    options: [
      { label: 'Package look', preview: <Switch defaultChecked aria-label='desk' /> },
      {
        label: 'Desk blue 28×18',
        preview: <Switch defaultChecked className={DESK} aria-label='desk blue' />,
        note: 'Not taken.',
      },
    ],
  },
  {
    title: 'D3 · May a switch wait for Save?',
    state: 'ruled',
    picked: 'Every switch stays a Switch',
    detail: 'Ruled 22 Dec: the 55 form switches stay switches; the hand-over list is cancelled.',
    options: [
      { label: 'Every switch stays a Switch' },
      { label: 'Split: dialogs and forms become Checkbox', note: 'Not taken.' },
    ],
  },
  {
    title: 'D4 · Filters and view options',
    state: 'ruled',
    picked: 'Leave as Switch',
    detail: 'Ruled 22 Dec: a later UI decision, revisited when needed.',
    options: [
      { label: 'Leave as Switch' },
      { label: 'Never a switch: Toggle or menu check items', note: 'Not taken.' },
    ],
  },
  {
    title: 'Switch rows',
    state: 'ruled',
    picked: 'ToggleGlyph now (A); a real Switch in the row later (D)',
    detail: 'Ruled 23 Dec.',
    options: [
      { label: 'ToggleGlyph now (A)', preview: <ToggleGlyph checked /> },
      {
        label: 'Real Switch in a label row, later (D)',
        preview: (
          <Lbl>
            <Switch defaultChecked />
            Calendar
          </Lbl>
        ),
      },
    ],
  },
  {
    title: 'Analytics shape',
    state: 'ruled',
    picked: 'Track in onCheckedChange',
    options: [
      { label: 'Track in onCheckedChange: SWITCH / name / {toChecked}' },
      {
        label: 'data-track-* on the hidden input: SELECTION_CHANGE {checked}',
        note: 'Not taken.',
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
  if (s.lg) lines.push('', "// Previewing the lg size (36×20), not taken: size='lg'");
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
      8px taller, and a grey focus ring. Main’s ui/Switch was 36×20 with a 14px thumb, muted off and
      no ring offset. The dashboard wrapper now draws this Switch and keeps its API (
      <code>checked</code>, <code>onCheckedChange</code>, <code>label</code>,{' '}
      <code>variant=&apos;desk&apos;</code> which draws nothing, plus <code>size</code> and{' '}
      <code>trackMetadata</code>). No package edit. Plan:{' '}
      <code>https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn</code>.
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
      dashboardLabel={`Dashboard · @/components/ui/Switch variant='${s.dashVariant}' (draws the package look)`}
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
          <ControlGroup title='Alternatives, not taken (V1 is ruled)'>
            <SelectControl
              label='on colour'
              value={s.on}
              options={ON_COLOURS}
              onChange={v => set('on', v)}
              hint='Ruled: coral primary'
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
              hint='Not taken: the ruled size is stock'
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
              title='Every switch look, before and now'
              description='Before is main: ui/Switch, ui/Checkbox or each site’s exact classes (hand-built ones drawn in a fixed state). Now is what the sites draw at HEAD. Rows marked migrated moved in that batch; the board and form switches, the Fast mode pill and the instant checkboxes are unchanged.'
            >
              <LooksTable looks={LOOKS} todayLabel='Before' plannedLabel='Now' />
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
