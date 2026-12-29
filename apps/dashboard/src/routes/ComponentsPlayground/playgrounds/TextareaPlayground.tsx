import { ReactElement, useState } from 'react';
import { Textarea } from '@xyne/ui/components/textarea';
import DashTextarea from '@/components/ui/Textarea/Textarea';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Textarea playground. Stock @xyne/ui Textarea with a control for every prop. The plan's wrapper
 * props (sizing model, min height, resize handle, ghost variant) are options, stock by default,
 * drawn as classNames on the stock component. With "Dashboard usage" on, today's ui/Textarea sits
 * next to it and the sections show the plan's four looks
 * (https://claude.ai/artifact/9psgedg3WyJ3C5ccGEtTEo).
 */

const SIZINGS = [
  'stock: field-sizing-content (grows, ignores rows)',
  'field-sizing-fixed + rows (D1)',
  'grows to maxRows 6 (D1, autoGrow)',
] as const;
type Sizing = (typeof SIZINGS)[number];
const MIN_HEIGHTS = ['stock: min-h-16 (64px)', 'today: min-h-20 (80px)'] as const;
type MinHeight = (typeof MIN_HEIGHTS)[number];
const RESIZES = ['stock: browser handle', 'resize-none (today)', 'resize-y'] as const;
type Resize = (typeof RESIZES)[number];
const VARIANTS = ['default', 'ghost (D8)'] as const;
type Variant = (typeof VARIANTS)[number];
const FOCUS = ['stock: ring-3 ring/50', 'today: ring-2 ring/10'] as const;
type Focus = (typeof FOCUS)[number];

interface Settings {
  value: string;
  placeholder: string;
  rows: string;
  disabled: boolean;
  readOnly: boolean;
  invalid: boolean;
  className: string;
  sizing: Sizing;
  minHeight: MinHeight;
  resize: Resize;
  variant: Variant;
  focus: Focus;
}

const DEFAULTS: Settings = {
  value: '',
  placeholder: 'Describe what happened',
  rows: '4',
  disabled: false,
  readOnly: false,
  invalid: false,
  className: '',
  sizing: SIZINGS[0],
  minHeight: MIN_HEIGHTS[0],
  resize: RESIZES[0],
  variant: VARIANTS[0],
  focus: FOCUS[0],
};

// Literal class strings, so Tailwind generates them.
const SIZING_CLASS = [
  '',
  'field-sizing-fixed',
  'max-h-[calc(6lh+1rem+2px)] overflow-y-auto',
] as const;
const MIN_HEIGHT_CLASS = ['', 'min-h-20'] as const;
const RESIZE_CLASS = ['', 'resize-none', 'resize-y'] as const;
const GHOST =
  'min-h-0 rounded-none border-0 bg-transparent p-0 focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent';
const TODAY_FOCUS = 'focus-visible:ring-2 focus-visible:ring-ring/10';

const proposedClass = (s: Settings): string =>
  cn(
    SIZING_CLASS[SIZINGS.indexOf(s.sizing)],
    MIN_HEIGHT_CLASS[MIN_HEIGHTS.indexOf(s.minHeight)],
    RESIZE_CLASS[RESIZES.indexOf(s.resize)],
    s.variant === VARIANTS[1] && GHOST,
    s.focus === FOCUS[1] && TODAY_FOCUS,
  );

/** Shows the rendered box: height, corner, padding. */
const Measured = ({ children }: { children: ReactElement }): ReactElement => {
  const [ref, box] = useMeasured(
    el => {
      const c = getComputedStyle(el);
      return {
        w: el.getBoundingClientRect().width,
        h: el.getBoundingClientRect().height,
        r: c.borderTopLeftRadius,
        p: `${c.paddingTop} ${c.paddingLeft}`,
        f: c.fontSize,
      };
    },
    root => root.querySelector<HTMLElement>('textarea'),
  );
  return (
    <div className='flex w-full max-w-sm flex-col items-center gap-2'>
      <div ref={ref} className='w-full'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>
        {box ? `${px(box.h)} tall · radius ${box.r} · padding ${box.p} · ${box.f}` : '–'}
      </span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Textarea reads (packages/xyne-ui/src/components/textarea/index.tsx). */
export const TEXTAREA_TOKENS: readonly TokenUse[] = [
  {
    token: 'input',
    uses: ['border', 'disabled: fill at 50%'],
    dormant: 'dark: fill at 30%, disabled at 80%',
  },
  { token: 'muted-foreground', uses: ['placeholder'] },
  { token: 'ring', uses: ['focus-visible: border, and ring at 50%'] },
  {
    token: 'destructive',
    uses: ['aria-invalid: border, and ring at 20%'],
    dormant: 'dark: border at 50%, ring at 40%',
  },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const PROSE =
  'Payments to two merchants failed between 14:02 and 14:09. The retries succeeded, but the webhook fired twice for each.';
const JSON_BODY =
  '{\n  "event": "ticket.created",\n  "ticket": "{{ticket.id}}",\n  "priority": "high"\n}';

export const LOOKS: readonly Look[] = [
  {
    id: 'boxed',
    name: 'Boxed, fixed rows',
    where:
      '76 sites · ui/Textarea: min-h 80, rounded-md, px-3 py-2, ring-2 ring/10 · e.g. RCAForm, AddChannelForm, desk settings, AI library dialogs',
    today: (
      <DashTextarea
        aria-label='Root cause, today'
        placeholder='What caused it?'
        rows={3}
        className='w-72'
      />
    ),
    planned: (
      <Textarea
        aria-label='Root cause, planned'
        placeholder='What caused it?'
        rows={3}
        className='w-72 field-sizing-fixed resize-none'
      />
    ),
    mapping: '<Textarea rows={3} /> — wrapper defaults field-sizing-fixed and resize-none',
    note: 'Height (64 vs 80), radius, padding and focus ring wait on D2, D4 and D5.',
    undecided: true,
  },
  {
    id: 'autogrow',
    name: 'Auto-growing',
    where:
      '15 sites · TicketDetails description, CreateTicketModal, ClawAgentCreateV2, ErrorReportModal title (scrollHeight in onChange), UserQuestionNode custom answer, MessageItem edit',
    today: (
      <DashTextarea
        aria-label='Title, today'
        rows={1}
        defaultValue='Webhook fired twice'
        className='min-h-0 w-72 overflow-hidden py-2'
      />
    ),
    planned: (
      <Textarea
        aria-label='Title, planned'
        defaultValue='Webhook fired twice'
        className='min-h-0 w-72 resize-none'
      />
    ),
    mapping:
      '<Textarea autoGrow maxRows={…} /> — stock field-sizing-content, capped by max-h; drops the JS height code',
    note: 'Type in the planned box to watch it grow by itself; the sites grow today’s box from JS in onChange, which this page doesn’t copy. field-sizing is Chromium-only (Electron included); Safari and Firefox keep the rows height.',
    undecided: true,
  },
  {
    id: 'ghost',
    name: 'Borderless, inline edit',
    where:
      '6 sites · FormBuilder description, AgentPersona system prompt, DashboardAiChat, SocialMediaReplyComposer, CreateTicketModal sub-ticket',
    today: (
      // Native textarea with FormBuilder.tsx:583's exact classes.
      <textarea
        aria-label='Form description, today'
        data-track-category='ComponentsPlayground'
        data-track-name='Textarea ghost look'
        placeholder='Add description'
        rows={2}
        className='mt-1 w-72 resize-none border-0 bg-transparent p-0 text-[14px] text-foreground placeholder:text-muted-foreground/50 focus:ring-0 focus:outline-hidden'
      />
    ),
    planned: (
      <Textarea
        aria-label='Form description, planned'
        placeholder='Add description'
        rows={2}
        className={cn('w-72 resize-none', GHOST)}
      />
    ),
    mapping: "<Textarea variant='ghost' /> (D8)",
    note: 'Ghost drawn here as border-0 bg-transparent p-0 and no focus ring; the variant itself is D8.',
    undecided: true,
  },
  {
    id: 'mono',
    name: 'Monospace / code',
    where:
      '12 sites · WebhookStepForm:612 JSON body (rows 8), TemplateAttachmentsField, StructuredOutput schema, CA cert, App Store private key, telephony mapping',
    today: (
      <DashTextarea
        aria-label='JSON body, today'
        rows={6}
        defaultValue={JSON_BODY}
        className='w-72 font-mono text-xs leading-relaxed'
      />
    ),
    planned: (
      <Textarea
        aria-label='JSON body, planned'
        rows={6}
        defaultValue={JSON_BODY}
        className='w-72 field-sizing-fixed resize-none font-mono text-xs leading-relaxed'
      />
    ),
    mapping: "<Textarea rows={8} className='font-mono text-xs leading-relaxed' />",
    note: 'With stock field-sizing-content, rows is ignored and the box shrinks to the text: why D1 matters here.',
  },
];

// ---- Open decisions -----------------------------------------------------------------------------

const Small = ({
  className,
  value = PROSE.slice(0, 60),
}: {
  className?: string;
  value?: string;
}): ReactElement => (
  <Textarea aria-label='Sample' defaultValue={value} rows={2} className={cn('w-56', className)} />
);

export const DECISIONS: readonly Decision[] = [
  {
    title: 'D1 · Sizing model',
    detail:
      'Stock grows with its content and ignores rows. Proposed: fixed by default, autoGrow + maxRows to opt in.',
    options: [
      {
        label: 'Wrapper default field-sizing-fixed; autoGrow opts in (proposed)',
        preview: <Small className='field-sizing-fixed' />,
      },
      { label: 'Stock field-sizing-content everywhere', preview: <Small /> },
    ],
  },
  {
    title: 'D2 · Minimum height',
    options: [
      { label: 'Stock 64px (min-h-16)', preview: <Small value='' /> },
      { label: 'Today’s 80px (min-h-20)', preview: <Small value='' className='min-h-20' /> },
    ],
  },
  {
    title: 'D3 · Resize handle',
    options: [
      {
        label: 'resize-none by default (proposed, matches today)',
        preview: <Small className='resize-none' />,
      },
      { label: 'Stock browser handle', preview: <Small /> },
      { label: 'resize-y', preview: <Small className='resize-y' /> },
    ],
  },
  {
    title: 'D4 · Radius and padding (shared with Input)',
    options: [
      { label: 'Stock rounded-lg, px-2.5 py-2', preview: <Small /> },
      { label: 'Today rounded-md, px-3 py-2', preview: <Small className='rounded-md px-3' /> },
    ],
  },
  {
    title: 'D5 · Focus ring (= Input’s D2)',
    detail: 'Click into each box to see it.',
    options: [
      { label: 'Stock ring-3 ring/50', preview: <Small /> },
      { label: 'Today ring-2 ring/10', preview: <Small className={TODAY_FOCUS} /> },
    ],
  },
  {
    title: 'D6 · aria-invalid red (shared with Input)',
    options: [
      {
        label: 'Stock destructive border + 20% ring',
        preview: <Textarea aria-label='Invalid sample' aria-invalid rows={2} className='w-56' />,
      },
      { label: 'Today: no invalid style on ui/Textarea' },
    ],
  },
  {
    title: 'D7 · Disabled tint (shared with Input)',
    options: [
      {
        label: 'Stock input/50 fill + 50% opacity',
        preview: (
          <Textarea
            aria-label='Disabled sample'
            disabled
            defaultValue='Disabled'
            rows={2}
            className='w-56'
          />
        ),
      },
      {
        label: 'Today: 50% opacity only',
        preview: (
          <DashTextarea
            aria-label='Disabled today'
            disabled
            defaultValue='Disabled'
            rows={2}
            className='min-h-0 w-56'
          />
        ),
      },
    ],
  },
  {
    title: 'D8 · Ghost variant',
    options: [
      { label: "variant='ghost' on the wrapper (proposed)", preview: <Small className={GHOST} /> },
      { label: 'className at each of the 6 sites' },
    ],
  },
  {
    title: 'Focus colour at sites that override it',
    activeColor: true,
    detail: 'Some sites draw focus with ring-primary, blue-500 or foreground instead of ring.',
    options: [
      { label: 'Move them to ring (stock)', preview: <Small /> },
      {
        label: 'Keep a primary focus',
        preview: <Small className='focus-visible:border-primary focus-visible:ring-primary/30' />,
      },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const toCode = (s: Settings): string => {
  const cls = cn(proposedClass(s), s.className);
  const props = [
    s.placeholder && `placeholder='${s.placeholder}'`,
    `rows={${s.rows}}`,
    s.disabled && 'disabled',
    s.readOnly && 'readOnly',
    s.invalid && 'aria-invalid',
    cls && `className='${cls}'`,
  ].filter(Boolean);
  const lines = [
    "import { Textarea } from '@xyne/ui/components/textarea';",
    '',
    `<Textarea ${props.join(' ')} />`,
  ];
  if (proposedClass(s))
    lines.push('', '// Previewing undecided wrapper options as classNames, not decided.');
  return lines.join('\n');
};

export const TextareaPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const shared = {
    value: s.value,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>): void => set('value', e.target.value),
    placeholder: s.placeholder,
    rows: Number(s.rows),
    disabled: s.disabled,
    readOnly: s.readOnly,
  };
  const invalid = s.invalid || undefined;

  const tokens = <TokensTable component='Textarea' tokens={TEXTAREA_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Textarea: <code>field-sizing-content</code> (grows with its text and
      ignores <code>rows</code>), <code>min-h-16</code> (64px), <code>rounded-lg</code>,{' '}
      <code>px-2.5 py-2</code>, 16px text (14px from md), an <code>input</code> border, a 3px{' '}
      <code>ring/50</code> focus ring, a destructive invalid state and an <code>input/50</code>{' '}
      disabled fill. Today’s ui/Textarea is 80px, <code>rounded-md</code>, <code>px-3</code>,{' '}
      <code>resize-none</code> and a 2px <code>ring/10</code> focus. No package edit is planned; the
      sizing, resize and ghost options belong to a dashboard wrapper. 109 sites. Plan:{' '}
      <code>https://claude.ai/artifact/9psgedg3WyJ3C5ccGEtTEo</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Measured>
          <Textarea
            aria-label='Textarea preview'
            {...shared}
            className={cn(proposedClass(s), s.className)}
          />
        </Measured>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · @/components/ui/Textarea, same props'
      dashboardPreview={
        <Measured>
          <DashTextarea
            aria-label='Textarea today'
            aria-invalid={invalid}
            {...shared}
            className={s.className}
          />
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <TextControl
              label='value'
              value={s.value}
              onChange={v => set('value', v)}
              placeholder='Type to see it grow'
            />
            <TextControl
              label='placeholder'
              value={s.placeholder}
              onChange={v => set('placeholder', v)}
            />
            <SelectControl
              label='rows'
              value={s.rows}
              options={['1', '2', '3', '4', '8'] as const}
              onChange={v => set('rows', v)}
              hint='Stock ignores rows (field-sizing-content)'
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
              label='aria-invalid'
              checked={s.invalid}
              onChange={v => set('invalid', v)}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='font-mono text-xs'
            />
          </ControlGroup>
          <ControlGroup title='Proposed, not decided'>
            <SelectControl
              label='sizing (D1)'
              value={s.sizing}
              options={SIZINGS}
              onChange={v => set('sizing', v)}
            />
            <SelectControl
              label='min height (D2)'
              value={s.minHeight}
              options={MIN_HEIGHTS}
              onChange={v => set('minHeight', v)}
            />
            <SelectControl
              label='resize (D3)'
              value={s.resize}
              options={RESIZES}
              onChange={v => set('resize', v)}
            />
            <SelectControl
              label='variant (D8)'
              value={s.variant}
              options={VARIANTS}
              onChange={v => set('variant', v)}
            />
            <SelectControl
              label='focus ring (D5)'
              value={s.focus}
              options={FOCUS}
              onChange={v => set('focus', v)}
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'states',
          label: 'States',
          content: (
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2' data-inspect-root>
              {(
                [
                  ['empty', {}],
                  ['filled', { defaultValue: PROSE }],
                  ['disabled', { disabled: true, defaultValue: 'Disabled' }],
                  ['read-only', { readOnly: true, defaultValue: 'Read-only' }],
                  ['invalid', { defaultValue: 'Invalid' }],
                ] as const
              ).map(([name, p]) => (
                <div key={name} className='flex flex-col gap-2 rounded-lg border border-border p-4'>
                  <Textarea
                    aria-label={name}
                    aria-invalid={name === 'invalid' || undefined}
                    placeholder='Placeholder'
                    className={proposedClass(s)}
                    {...p}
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
              description='109 sites in four looks. Today’s column is ui/Textarea or the site’s exact classes; the planned column is the stock Textarea with the proposed wrapper behaviour drawn as classNames, since nothing is decided.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Textarea, proposed wrapper' />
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
