/* eslint-disable jsx-a11y/label-has-associated-control -- today's looks reproduce unassociated labels on purpose */
import { ComponentProps, ReactElement, ReactNode, useId, useState } from 'react';
import { Checkbox } from '@xyne/ui/components/checkbox';
import { Input } from '@xyne/ui/components/input';
import { Label } from '@xyne/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@xyne/ui/components/radio-group';
import { Switch } from '@xyne/ui/components/switch';
import { Checkbox as DashCheckbox } from '@/components/ui/Checkbox/Checkbox';
import { FieldLabel } from '@/components/ui/Field/Field';
import { Radio, RadioGroup as DashRadioGroup } from '@/components/ui/RadioGroup/RadioGroup';
import { Switch as DashSwitch } from '@/components/ui/Switch';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Label playground. Stock @xyne/ui Label with each way a control can be tied to it, plus the
 * plan's proposed dashboard wrapper (size, leading-5, required/optional markers, choice-row weight)
 * as opt-in options, since none is decided. With "Dashboard usage" on, a field label drawn with
 * today's most common classes sits next to it (https://claude.ai/artifact/DcTFA16BoToCokiTTxttB7).
 */

const CONTROLS = [
  'input below (htmlFor)',
  'Checkbox inside',
  'Switch inside',
  'Checkbox before (peer + htmlFor)',
  'none',
] as const;
type ControlKind = (typeof CONTROLS)[number];

const SIZES = ['(stock: no size prop)', 'md 14px', 'sm 12px'] as const;
type Size = (typeof SIZES)[number];
const MARKS = ['none', 'required', 'optional'] as const;
type Mark = (typeof MARKS)[number];

interface Settings {
  text: string;
  control: ControlKind;
  controlDisabled: boolean;
  groupDisabled: boolean;
  className: string;
  size: Size;
  leading: boolean;
  mark: Mark;
  choiceWeight: boolean;
}

const DEFAULTS: Settings = {
  text: 'Project name',
  control: 'input below (htmlFor)',
  controlDisabled: false,
  groupDisabled: false,
  className: '',
  size: '(stock: no size prop)',
  leading: false,
  mark: 'none',
  choiceWeight: false,
};

const noop = (): void => undefined;

// ---- The plan's wrapper, not built yet -----------------------------------------------------------

/** The plan's dashboard ui/Label: stock Label, leading-5 (D1), md/sm (D2), markers (D4). */
const PlannedLabel = ({
  size = 'md',
  leading = true,
  required,
  optional,
  className,
  children,
  ...props
}: ComponentProps<'label'> & {
  size?: 'md' | 'sm';
  leading?: boolean;
  required?: boolean;
  optional?: boolean;
}): ReactElement => (
  <Label className={cn(leading && 'leading-5', size === 'sm' && 'text-xs', className)} {...props}>
    {children}
    {required && (
      <span aria-hidden className='-ml-1 text-destructive'>
        *
      </span>
    )}
    {optional && <span className='-ml-1 font-normal text-muted-foreground'>(optional)</span>}
  </Label>
);

const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, m] = useMeasured(
    el => {
      const cs = getComputedStyle(el);
      return `${px(cs.fontSize)} / ${cs.fontWeight} / ${cs.lineHeight === 'normal' ? 'normal' : px(cs.lineHeight)} · ${px(el.getBoundingClientRect().height)} tall`;
    },
    root => root.querySelector<HTMLElement>('label'),
  );
  return (
    <div className='flex flex-col items-center gap-2'>
      <div ref={ref} className='flex flex-col items-start'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>{m ?? '–'}</span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Label reads (packages/xyne-ui/src/components/label/index.tsx). */
export const LABEL_TOKENS: readonly TokenUse[] = [
  {
    token: 'foreground',
    uses: [],
    dormant:
      'stock sets no colour and inherits; today’s labels set text-foreground (D5 proposes none)',
  },
  {
    token: 'muted-foreground',
    uses: [],
    dormant: 'today’s sm checkbox text, RadioGroup caption and section captions; D4 “(optional)”',
  },
  { token: 'destructive', uses: [], dormant: 'D4 required marker (wrapper prop)' },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const FIELD = 'block text-sm font-medium text-foreground';
const box = 'mt-1.5 h-8 w-48 rounded-md border border-border bg-background';

const Field = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-col'>
    {children}
    <span className={box} />
  </div>
);

export const LOOKS: readonly Look[] = [
  {
    id: 'field',
    name: 'Field label, 14/500/20',
    where: '152 sites · e.g. ProjectDialogs:142 “Project name”',
    today: (
      <Field>
        <label className={FIELD}>Project name</label>
      </Field>
    ),
    planned: (
      <Field>
        <PlannedLabel>Project name</PlannedLabel>
      </Field>
    ),
    mapping: "<label className='block text-sm font-medium text-foreground'> → <Label>",
    note: 'Margins and colour overrides stay at the call site (D8, D5). Stock leading-none would make it 14px tall; the wrapper adds leading-5 (D1).',
    undecided: true,
  },
  {
    id: 'fieldlabel',
    name: 'FieldLabel, 11.5px/600',
    where: '20 sites · ui/Field · e.g. DynamicFieldInput:67',
    today: (
      <>
        <FieldLabel required>Priority</FieldLabel>
        <FieldLabel optional>Due date</FieldLabel>
      </>
    ),
    planned: (
      <>
        <PlannedLabel size='sm' required>
          Priority
        </PlannedLabel>
        <PlannedLabel size='sm' optional>
          Due date
        </PlannedLabel>
      </>
    ),
    mapping: "<FieldLabel required> → <Label size='sm' required>",
    note: '11.5px → 12px and 600 → 500 (D2); markers become wrapper props (D4). Lands in the Field session’s PR.',
    undecided: true,
  },
  {
    id: 'small',
    name: 'Small field labels, 12–13px',
    where: '~59 sites · e.g. EditAppForm:181 “Command name”, FlowBoardCreateScreen:302',
    today: (
      <>
        <label className='block text-xs font-medium text-foreground'>Command name</label>
        <label className='text-[13px] font-medium text-foreground'>Board name</label>
      </>
    ),
    planned: (
      <>
        <PlannedLabel size='sm'>Command name</PlannedLabel>
        <PlannedLabel size='sm'>Board name</PlannedLabel>
      </>
    ),
    mapping: "text-xs / text-[13px] font-medium → <Label size='sm'>",
    note: 'Or keep each size via className (D2).',
    undecided: true,
  },
  {
    id: 'checkbox-row',
    name: 'Choice row: Checkbox',
    where: '60 sites · ui/Checkbox · e.g. UpdateAssignmentStatusModal:204',
    today: (
      <>
        <DashCheckbox checked onChange={noop} label='Notify assignee' />
        <DashCheckbox checked onChange={noop} size='sm' label='Notify assignee' />
      </>
    ),
    planned: (
      <>
        <PlannedLabel className='font-normal'>
          <Checkbox defaultChecked />
          Notify assignee
        </PlannedLabel>
        <PlannedLabel size='sm' className='font-normal text-muted-foreground'>
          <Checkbox defaultChecked className='size-3 rounded-[3px] [&_svg]:size-2.5' />
          Notify assignee
        </PlannedLabel>
      </>
    ),
    mapping: '<Label><Checkbox />{text}</Label>, font-normal through the wrapper',
    note: 'md 13px/500 → 14px/400 (D2, D3). The Checkbox plan’s D-C5 would keep 13px/500 instead.',
    undecided: true,
  },
  {
    id: 'switch-row',
    name: 'Choice row: Switch',
    where: '11 sites with a label · ui/Switch · e.g. AutomationBuilder:1143',
    today: <DashSwitch checked onCheckedChange={noop} label='Run on weekends' id='pg-label-sw' />,
    planned: (
      <PlannedLabel className='gap-3 font-normal'>
        <Switch defaultChecked />
        Run on weekends
      </PlannedLabel>
    ),
    mapping: '<Label className=gap-3><Switch />{label}</Label>',
    note: 'Keeps gap-3 (12px) until typography is decided.',
  },
  {
    id: 'radio-row',
    name: 'Choice row: Radio',
    where: '19 sites · ui/RadioGroup · e.g. ScheduleCallModal:1591',
    today: (
      <DashRadioGroup value='pg-label-a' onChange={noop} name='pg-label-today'>
        <Radio value='pg-label-a'>Everyone</Radio>
      </DashRadioGroup>
    ),
    planned: (
      <RadioGroup defaultValue='a'>
        <PlannedLabel className='font-normal'>
          <RadioGroupItem value='a' />
          Everyone
        </PlannedLabel>
      </RadioGroup>
    ),
    mapping: '<Label><RadioGroupItem />…</Label>; with subtext, useId() + htmlFor',
    note: 'Never ids derived from the value (today id={value} collides across groups).',
  },
  {
    id: 'desk',
    name: 'Desk label',
    where:
      '26 sites · .text-desk-label (global.css:1074) and a LABEL constant · e.g. AIClassificationConfig:164',
    today: (
      <Field>
        <label className='text-desk-label'>Category field name *</label>
      </Field>
    ),
    planned: (
      <Field>
        <PlannedLabel className='text-desk-label'>Category field name *</PlannedLabel>
      </Field>
    ),
    mapping: "<Label className='text-desk-label'>",
    note: '14px/500/16.8px, -0.1px tracking, kept on top until the Desk type scale is settled.',
  },
  {
    id: 'caption',
    name: 'Uppercase section caption',
    where: '27 sites · e.g. ConfluenceMigrationScreen:371, DashboardVariablesBar:334',
    today: (
      <>
        <label className='mb-2 block text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase'>
          Confluence space key
        </label>
        <label className='block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'>
          Target project
        </label>
      </>
    ),
    planned: (
      <span className='block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase'>
        Target project
      </span>
    ),
    mapping: 'not a Label → SectionLabel text style as a <legend> or aria-labelledby (D6)',
    note: 'Over a single input (e.g. QUERY NAME) it stays a Label with this className and a fixed htmlFor.',
    undecided: true,
  },
  {
    id: 'regular',
    name: 'Regular 14/400',
    where: '13 sites · e.g. AddChannelForm:1198 “App display name”',
    today: (
      <Field>
        <label className='block text-sm text-foreground'>App display name</label>
      </Field>
    ),
    planned: (
      <Field>
        <PlannedLabel className='font-normal'>App display name</PlannedLabel>
      </Field>
    ),
    mapping: "<Label className='font-normal'>",
  },
  {
    id: 'radio-caption',
    name: 'RadioGroup caption',
    where: '3 sites · RadioGroup:65 · e.g. AddChannelForm:1695 “Channel Visibility”',
    today: (
      <label className='block text-sm font-normal text-muted-foreground'>Channel Visibility</label>
    ),
    planned: (
      <span className='block text-sm text-muted-foreground'>Channel Visibility (group name)</span>
    ),
    mapping: 'not a Label → aria-labelledby on the group root, or a legend',
    note: 'Today its htmlFor points at an id nothing has.',
  },
  {
    id: 'oneoffs',
    name: 'One-offs',
    where: '9 sites · sr-only (2), 16px text-md (EditAppForm:1388), dropzones, search boxes',
    today: <label className='block text-base font-medium text-foreground'>Description</label>,
    planned: <PlannedLabel className='text-base'>Description</PlannedLabel>,
    mapping: 'Label + className; dropzones, search boxes and switch-drawn labels stay <label>',
  },
];

// ---- Open decisions -----------------------------------------------------------------------------

export const DECISIONS: readonly Decision[] = [
  {
    title: 'D1 · Line height',
    options: [
      {
        label: 'Wrapper adds leading-5, 20px (recommended)',
        preview: <PlannedLabel>Project name</PlannedLabel>,
      },
      { label: 'Stock leading-none, 14px', preview: <Label>Project name</Label> },
    ],
  },
  {
    title: 'D2 · Sizes',
    detail: 'Visible change: 11.5px → 12px, and Checkbox text 13px → 14px.',
    options: [
      {
        label: 'Two sizes, md 14 and sm 12 (recommended)',
        preview: (
          <>
            <PlannedLabel>Medium</PlannedLabel>
            <PlannedLabel size='sm'>Small</PlannedLabel>
          </>
        ),
      },
      { label: 'Keep every size via className (11.5, 12, 12.5, 13, 14)' },
    ],
  },
  {
    title: 'D3 · Choice-row weight',
    detail: 'Checkbox md drops 500 → 400 on 60 sites.',
    options: [
      {
        label: 'font-normal for choice rows, 500 for field labels (recommended)',
        preview: (
          <PlannedLabel className='font-normal'>
            <Checkbox defaultChecked />
            Notify me
          </PlannedLabel>
        ),
      },
      {
        label: 'Stock 500 everywhere',
        preview: (
          <PlannedLabel>
            <Checkbox defaultChecked />
            Notify me
          </PlannedLabel>
        ),
      },
    ],
  },
  {
    title: 'D4 · Required / optional',
    options: [
      {
        label: 'Wrapper props (recommended)',
        preview: (
          <>
            <PlannedLabel required>Title</PlannedLabel>
            <PlannedLabel optional>Notes</PlannedLabel>
          </>
        ),
      },
      { label: 'Markers stay at each call site (raw text-red-500 / text-red-600 today)' },
    ],
  },
  {
    title: 'D5 · Default colour',
    options: [
      { label: 'None, inherit (recommended)' },
      { label: 'text-foreground in the wrapper' },
    ],
  },
  {
    title: 'D6 · Section captions',
    options: [
      { label: 'SectionLabel text style, not a Label (recommended)' },
      { label: 'Label with a caption className' },
    ],
  },
  {
    title: 'D7 · Fix broken associations during the move',
    detail: '74 sites are tied to no control; analytics counts will shift.',
    options: [
      { label: 'Yes, in batch 6 as separate PRs (recommended)' },
      { label: 'Move as-is, fix later' },
    ],
  },
  {
    title: 'D8 · Spacing below labels',
    options: [
      { label: 'Margins stay at the call site (recommended)' },
      { label: 'Wrapper owns the gap' },
    ],
  },
  {
    title: 'Disabled dimming with Base UI controls',
    detail:
      'peer-disabled: never matches a Base UI control (its root is a span). Shared with the Checkbox session.',
    options: [
      { label: 'data-disabled:opacity-50 data-disabled:cursor-not-allowed in the wrapper' },
      { label: 'A documented package fix' },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const wrapper = s.size !== '(stock: no size prop)' || s.leading || s.mark !== 'none';
  const props = [
    s.control === 'input below (htmlFor)' && "htmlFor='name'",
    s.control === 'Checkbox before (peer + htmlFor)' && "htmlFor='notify'",
    wrapper && s.size === 'sm 12px' && "size='sm'",
    wrapper && s.mark !== 'none' && s.mark,
    cn(s.choiceWeight && 'font-normal', s.className) &&
      `className='${cn(s.choiceWeight && 'font-normal', s.className)}'`,
  ].filter(Boolean);
  const open = `<Label${props.length ? ` ${props.join(' ')}` : ''}>`;
  const lines = [
    wrapper
      ? "import { Label } from '@/components/ui/Label'; // planned wrapper, not built"
      : "import { Label } from '@xyne/ui/components/label';",
    '',
  ];
  const dis = s.controlDisabled ? ' disabled' : '';
  switch (s.control) {
    case 'input below (htmlFor)':
      lines.push(`${open}${s.text}</Label>`, `<Input id='name'${dis} />`);
      break;
    case 'Checkbox inside':
      lines.push(open, `  <Checkbox${dis} />`, `  ${s.text}`, '</Label>');
      break;
    case 'Switch inside':
      lines.push(open, `  <Switch${dis} />`, `  ${s.text}`, '</Label>');
      break;
    case 'Checkbox before (peer + htmlFor)':
      lines.push(`<Checkbox id='notify'${dis} />`, `${open}${s.text}</Label>`);
      break;
    default:
      lines.push(`${open}${s.text}</Label>`);
  }
  if (s.groupDisabled)
    lines.unshift("// wrapped in <div className='group' data-disabled='true'>", '');
  return lines.join('\n');
};

const Preview = ({ s }: { s: Settings }): ReactElement => {
  const id = useId();
  const wrapper = s.size !== '(stock: no size prop)' || s.leading || s.mark !== 'none';
  const className = cn(s.choiceWeight && 'font-normal', s.className);
  const L = ({ children, htmlFor }: { children: ReactNode; htmlFor?: string }): ReactElement =>
    wrapper ? (
      <PlannedLabel
        size={s.size === 'sm 12px' ? 'sm' : 'md'}
        leading={s.leading}
        required={s.mark === 'required'}
        optional={s.mark === 'optional'}
        className={className}
        htmlFor={htmlFor}
      >
        {children}
      </PlannedLabel>
    ) : (
      <Label className={className} htmlFor={htmlFor}>
        {children}
      </Label>
    );
  let body: ReactNode;
  switch (s.control) {
    case 'input below (htmlFor)':
      body = (
        <div className='flex flex-col gap-1.5'>
          <L htmlFor={id}>{s.text}</L>
          <Input id={id} disabled={s.controlDisabled} className='w-56' />
        </div>
      );
      break;
    case 'Checkbox inside':
      body = (
        <L>
          <Checkbox defaultChecked disabled={s.controlDisabled} />
          {s.text}
        </L>
      );
      break;
    case 'Switch inside':
      body = (
        <L>
          <Switch defaultChecked disabled={s.controlDisabled} />
          {s.text}
        </L>
      );
      break;
    case 'Checkbox before (peer + htmlFor)':
      body = (
        <div className='flex items-center gap-2'>
          <Checkbox id={id} defaultChecked disabled={s.controlDisabled} />
          <L htmlFor={id}>{s.text}</L>
        </div>
      );
      break;
    default:
      body = <L>{s.text}</L>;
  }
  return (
    <Measured>
      <div className='group' data-disabled={s.groupDisabled ? 'true' : undefined}>
        {body}
      </div>
    </Measured>
  );
};

export const LabelPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Label' tokens={LABEL_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Label: a <code>label</code> with{' '}
      <code>flex items-center gap-2 text-sm leading-none font-medium select-none</code>, no colour
      of its own, dimmed by a <code>group</code> ancestor with{' '}
      <code>data-disabled=&quot;true&quot;</code> or a <code>peer</code> control that is{' '}
      <code>:disabled</code>. Base UI controls render a span root, so <code>peer-disabled:</code>{' '}
      never fires for Checkbox, Switch or Radio; try “Checkbox before” with the control disabled. No
      package edit is planned; the dashboard gets a <code>ui/Label</code> wrapper (not built),
      previewed here when any “Proposed” option is on. Not in the plan: the FilterRuleBuilder chips
      (FilterRuleBuilder:130) are labels with a selected blue state; that is an active colour, so
      ask before changing it. Plan: <code>https://claude.ai/artifact/DcTFA16BoToCokiTTxttB7</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={<Preview s={s} />}
      code={toCode(s)}
      dashboardLabel={`Dashboard today · <label className='${FIELD}'>`}
      dashboardPreview={
        <Measured>
          <div className='flex flex-col gap-1.5'>
            <label className={FIELD}>{s.text}</label>
            <span className='h-8 w-56 rounded-md border border-border bg-background' />
          </div>
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <TextControl label='children' value={s.text} onChange={v => set('text', v)} />
            <SelectControl
              label='control'
              value={s.control}
              options={CONTROLS}
              onChange={v => set('control', v)}
            />
            <ToggleControl
              label='control disabled'
              checked={s.controlDisabled}
              onChange={v => set('controlDisabled', v)}
              hint='peer-disabled: only fires for a native control'
            />
            <ToggleControl
              label="group data-disabled='true'"
              checked={s.groupDisabled}
              onChange={v => set('groupDisabled', v)}
              hint='The way stock Label dims'
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='text-muted-foreground'
            />
          </ControlGroup>
          <ControlGroup title='Proposed wrapper, not decided'>
            <SelectControl
              label='size (D2)'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
            />
            <ToggleControl
              label='leading-5 (D1)'
              checked={s.leading}
              onChange={v => set('leading', v)}
              hint='20px line instead of leading-none'
            />
            <SelectControl
              label='marker (D4)'
              value={s.mark}
              options={MARKS}
              onChange={v => set('mark', v)}
            />
            <ToggleControl
              label='font-normal for choice rows (D3)'
              checked={s.choiceWeight}
              onChange={v => set('choiceWeight', v)}
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'controls',
          label: 'Ways to tie a control',
          content: (
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2' data-inspect-root>
              {CONTROLS.map(c => (
                <div
                  key={c}
                  className='flex flex-col items-center gap-3 rounded-lg border border-border p-5'
                >
                  <Preview s={{ ...s, control: c }} />
                  <span className='font-mono text-[11px] text-muted-foreground'>{c}</span>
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
              description='480 label call sites (460 inventoried with computed style). Today’s column uses each site’s exact classes or the dashboard component; the planned column is the plan’s ui/Label wrapper (leading-5, md/sm, markers), which isn’t built yet.'
            >
              <LooksTable looks={LOOKS} plannedLabel='On @xyne/ui, as planned (wrapper preview)' />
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
