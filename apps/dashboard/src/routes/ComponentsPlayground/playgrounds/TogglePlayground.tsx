import { ReactElement, ReactNode, useState } from 'react';
import { Bold, Eye, Mic, Star } from 'lucide-react';
import { Toggle } from '@xyne/ui/components/toggle';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';
import { PressedColourTab } from './togglePressedColour';

/**
 * Toggle playground. The @xyne/ui Toggle (Base UI) with the Xyne edits ruled on 21 Dec: the package
 * Button's size set (T3), muted text at rest with ink on hover and when pressed (T5), and corners read
 * through --theme(). A control for every prop. "Dashboard usage" shows the pressed looks the Toggle plan
 * found (https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN); under the rulings they all take the neutral
 * pressed fill.
 */

// `reaction` is Toggle-only (its own reactionToggleVariants), so it is added by hand here.
const VARIANTS = ['default', 'outline', 'reaction'] as const;
type Variant = (typeof VARIANTS)[number];
const SIZES = [
  'xs',
  'sm',
  'default',
  'lg',
  'xl',
  'icon-xs',
  'icon-sm',
  'icon',
  'icon-lg',
  'icon-xl',
] as const;
type Size = (typeof SIZES)[number];
const FACES = ['icon', 'text', 'icon + text'] as const;
type Face = (typeof FACES)[number];

interface Settings {
  pressed: boolean;
  disabled: boolean;
  invalid: boolean;
  variant: Variant;
  size: Size;
  face: Face;
  text: string;
  className: string;
}

const DEFAULTS: Settings = {
  pressed: true,
  disabled: false,
  invalid: false,
  variant: 'default',
  size: 'default',
  face: 'icon',
  text: 'Bold',
  className: '',
};

const toCode = (s: Settings): string => {
  const props = [
    s.pressed && 'pressed',
    s.disabled && 'disabled',
    s.invalid && 'aria-invalid',
    s.variant !== 'default' && `variant='${s.variant}'`,
    s.size !== 'default' && `size='${s.size}'`,
    s.className && `className='${s.className}'`,
  ].filter(Boolean);
  const body =
    s.face === 'icon' ? '<Bold />' : s.face === 'text' ? s.text : `<Bold />\n  ${s.text}`;
  return [
    "import { Toggle } from '@xyne/ui/components/toggle';",
    '',
    `<Toggle${props.length ? ' ' + props.join(' ') : ''}>`,
    `  ${body}`,
    '</Toggle>',
  ].join('\n');
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the Toggle reads (packages/xyne-ui/src/components/toggle/index.tsx). */
export const TOGGLE_TOKENS: readonly TokenUse[] = [
  { token: 'muted-foreground', uses: ['text at rest'] },
  { token: 'muted', uses: ['hover fill', 'pressed fill'] },
  { token: 'foreground', uses: ['hover text', 'pressed text'] },
  { token: 'input', uses: ['outline border'] },
  { token: 'ring', uses: ['focus ring'] },
  { token: 'destructive', uses: ['invalid border and ring'] },
  { token: 'radius', uses: ['xs, sm, icon-xs and icon-sm corners, through --theme()'] },
];

// ---- Dashboard usage: the 11 pressed looks -------------------------------------------------------

const Mark = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='text-[10px] text-muted-foreground'>{children}</span>
);

/** Today's markup for one look, idle and pressed side by side (classes read from code). */
const Today = ({
  base,
  on,
  children,
  surface,
}: {
  base: string;
  on: string;
  children: ReactNode;
  surface?: string;
}): ReactElement => (
  <div className={cn('flex items-center gap-3 rounded-md p-1.5', surface)}>
    <div className='flex flex-col items-center gap-1'>
      <span className={cn(base, 'cursor-default')}>{children}</span>
      <Mark>idle</Mark>
    </div>
    <div className='flex flex-col items-center gap-1'>
      <span className={cn(base, on, 'cursor-default')}>{children}</span>
      <Mark>pressed</Mark>
    </div>
  </div>
);

/** The stock Toggle for the same look, idle and pressed. */
const Stock = ({
  children,
  variant = 'default',
  size = 'default',
  surface,
}: {
  children: ReactNode;
  variant?: Variant;
  size?: Size;
  surface?: string;
}): ReactElement => (
  <div className={cn('flex items-center gap-3 rounded-md p-1.5', surface)}>
    <div className='flex flex-col items-center gap-1'>
      <Toggle variant={variant} size={size} aria-label='idle'>
        {children}
      </Toggle>
      <Mark>idle</Mark>
    </div>
    <div className='flex flex-col items-center gap-1'>
      <Toggle variant={variant} size={size} pressed aria-label='pressed'>
        {children}
      </Toggle>
      <Mark>pressed</Mark>
    </div>
  </div>
);

const ICON = 'size-4';
const ROUND = 'inline-flex items-center justify-center';

const LOOKS: Look[] = [
  {
    id: 'toolbar',
    name: '1 · Editor toolbar',
    where: '28 sites: 28×28, 4px corners; the email toolbar is the same at 22px (p-1, 14px icon)',
    today: (
      <Today
        base={`${ROUND} h-7 w-7 rounded text-muted-foreground transition-colors duration-200 ease-in-out hover:bg-accent`}
        on='bg-muted text-primary'
      >
        <Bold className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Bold />
      </Stock>
    ),
    mapping: '<Toggle size="sm"> (28); pressed colour is C1',
    note: 'Idle muted icon, pressed bg-muted with a coral icon, no focus style today. Stock sm corners render square until the --theme() edit lands.',
  },
  {
    id: 'neutral',
    name: '2 · Neutral fill',
    where: '9 sites (e.g. file preview Wrap / Pages): 28px, rounded-md',
    today: (
      <Today base={`${ROUND} h-7 gap-1 rounded-md px-2.5 text-sm`} on='bg-muted text-foreground'>
        Wrap
      </Today>
    ),
    planned: <Stock size='sm'>Wrap</Stock>,
    mapping: '<Toggle size="sm">Wrap</Toggle>',
    note: 'Pressed bg-muted text-foreground: the stock look.',
  },
  {
    id: 'text-colour',
    name: '3 · Text colour only',
    where: '3 sites (Streams focus / pin): pressed text-primary, no fill',
    today: (
      <Today base={`${ROUND} h-7 w-7 rounded-md text-muted-foreground`} on='text-primary'>
        <Star className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Star />
      </Stock>
    ),
    mapping: '<Toggle size="sm" className="aria-pressed:bg-transparent aria-pressed:text-primary">',
    note: 'Needs a special tone (C2): stock pressed always fills.',
  },
  {
    id: 'coral',
    name: '4 · Coral fill or tint',
    where:
      '7 sites: Diff is the Button default variant when on; publish is border-primary/30 bg-primary/10 text-primary',
    today: (
      <Today
        base={`${ROUND} h-7 gap-1 rounded-md border border-input px-2.5 text-sm`}
        on='border-primary/30 bg-primary/10 text-primary'
      >
        Publish
      </Today>
    ),
    planned: (
      <Stock variant='outline' size='sm'>
        Publish
      </Stock>
    ),
    mapping: '<Toggle variant="outline"> + a coral pressed tone (C2)',
  },
  {
    id: 'amber',
    name: '5 · Amber',
    where:
      '4 sites: star filled text-status-pending; Fast mode is a bg-secondary pill with amber text',
    today: (
      <Today base={`${ROUND} h-7 w-7 rounded-md text-muted-foreground`} on='text-status-pending'>
        <Star className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Star />
      </Stock>
    ),
    mapping: '<Toggle> + an amber pressed tone (C2)',
  },
  {
    id: 'inverted',
    name: '6 · Inverted media',
    where: '4 sites: bg-foreground text-background, 36–40px, rounded-xl or round',
    today: (
      <Today
        base={`${ROUND} size-10 rounded-xl bg-muted text-foreground`}
        on='bg-foreground text-background'
      >
        <Mic className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='lg'>
        <Mic />
      </Stock>
    ),
    mapping: '<Toggle size="lg"> + an inverted pressed tone (C2); 40px needs xl (T2)',
  },
  {
    id: 'recording',
    name: '7 · Recording red',
    where: '4 sites: bg-red-100 text-red-600',
    today: (
      <Today
        base={`${ROUND} h-7 w-7 rounded-md text-muted-foreground`}
        on='bg-red-100 text-red-600'
      >
        <Mic className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Mic />
      </Stock>
    ),
    mapping: '<Toggle> + a red pressed tone (C2)',
  },
  {
    id: 'destructive',
    name: '8 · Destructive tint',
    where: '2 sites: bg-destructive/10 text-destructive',
    today: (
      <Today
        base={`${ROUND} h-7 w-7 rounded-md text-muted-foreground`}
        on='bg-destructive/10 text-destructive'
      >
        <Eye className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Eye />
      </Stock>
    ),
    mapping: '<Toggle> + a destructive pressed tone (C2)',
  },
  {
    id: 'on-dark',
    name: '9 · White on a dark surface',
    where: '3 sites: find bar Aa / ab, 24px, bg-white/20',
    today: (
      <Today
        surface='bg-zinc-800'
        base={`${ROUND} h-6 min-w-6 rounded text-xs text-white/70`}
        on='bg-white/20 text-white'
      >
        Aa
      </Today>
    ),
    planned: <Stock surface='bg-zinc-800'>Aa</Stock>,
    mapping: '<Toggle size="xs"> (T2) with a dark-surface tone (C2)',
    note: 'Stock has no 24px size (T2).',
  },
  {
    id: 'switch',
    name: '10 · Drawn as a switch',
    where:
      '6 sites: the 20×36 primary track, the 14×24 Radix track and the 16×28 hand-rolled track',
    today: (
      <Today
        base='inline-flex h-4 w-7 items-center rounded-full bg-muted p-0.5'
        on='justify-end bg-primary'
      >
        <span className='size-3 rounded-full bg-background' />
      </Today>
    ),
    planned: <Stock size='sm'>Unread</Stock>,
    mapping: 'Toggle with text, or stay a Switch (per site; see the Switch page)',
    note: 'These read as settings or filters; the plan decides per site whether each is a Toggle or a Switch.',
  },
  {
    id: 'no-pressed',
    name: '11 · No pressed look',
    where: '7 sites: icon swap only (password eye, video toggle)',
    today: (
      <Today base={`${ROUND} h-7 w-7 rounded-md text-muted-foreground hover:bg-accent`} on=''>
        <Eye className={ICON} />
      </Today>
    ),
    planned: (
      <Stock size='sm'>
        <Eye />
      </Stock>
    ),
    mapping: 'Stock pressed fill would appear; keep the icon swap and drop it with className',
  },
];

// ---- Measured today (Classic, 19 Dec, from the running app) --------------------------------------

interface Measured {
  site: string;
  size: string;
  corner: string;
  idle: string;
  pressed: string;
}

const MEASURED: readonly Measured[] = [
  {
    site: 'Editor toolbars (chat, mobile, Desk signature)',
    size: '28×28',
    corner: '4px',
    idle: 'muted ink',
    pressed: 'muted fill, coral icon',
  },
  {
    site: 'Email bubble toolbar',
    size: 'smaller (22px)',
    corner: '4px',
    idle: 'muted ink',
    pressed: 'only bold, italic, underline, strike hold state; list and quote do not',
  },
  {
    site: 'FilePreview Wrap / Pages, SDLC folder Comments',
    size: '28×28',
    corner: '6px',
    idle: 'transparent, muted ink',
    pressed: 'muted fill, ink (closest to stock)',
  },
  {
    site: 'SDLC header Discussions',
    size: '30×30',
    corner: '8px',
    idle: 'transparent',
    pressed: 'muted fill',
  },
  {
    site: 'Track Discussions (with label)',
    size: '119×30',
    corner: '8px',
    idle: 'transparent',
    pressed: 'muted fill',
  },
  {
    site: 'SDLC file-row Discussions',
    size: '28×28',
    corner: '6px',
    idle: 'transparent',
    pressed: 'white fill, ink',
  },
  {
    site: 'SDLC folder-tree Conversations',
    size: '24×24',
    corner: '6px',
    idle: 'no fill',
    pressed: 'no fill',
  },
  {
    site: 'Knowledge Pin',
    size: '59×28',
    corner: '6px',
    idle: 'bordered',
    pressed: 'same as idle; label flips Pin / Unpin',
  },
  {
    site: 'Search Compare',
    size: '93×26',
    corner: '6px',
    idle: 'bordered',
    pressed: 'coral fill, white text',
  },
  {
    site: 'Release search exact chip (“ab”)',
    size: '32×18',
    corner: '4px',
    idle: 'idle',
    pressed: 'blue tint rgb(238,240,251), ink rgb(68,91,178)',
  },
  {
    site: 'Canvas Diff and Annotate',
    size: '—',
    corner: '—',
    idle: '—',
    pressed: 'coral fill, white text or icon',
  },
  {
    site: 'Fast mode (68px pill), ticket view star',
    size: '68px pill / —',
    corner: '—',
    idle: '—',
    pressed: 'amber rgb(217,119,6)',
  },
  {
    site: 'Call history “Show channel calls”',
    size: '36×20',
    corner: 'switch',
    idle: '—',
    pressed: 'coral',
  },
  {
    site: 'Activity “Show unread only”',
    size: '24×14',
    corner: 'switch',
    idle: '—',
    pressed: 'coral',
  },
  {
    site: 'App picker Publish',
    size: '28×28',
    corner: '6px',
    idle: 'muted ink',
    pressed: 'off and hover only',
  },
];

const MeasuredTable = (): ReactElement => (
  <div className='flex flex-col gap-2'>
    <p className='text-xs text-muted-foreground'>
      Today’s looks measured from the running app in Classic, 19 Dec (no Midnight yet). References
      for the plan, not decided looks. Colours: muted ink rgb(113,113,122), ink rgb(35,34,41), muted
      fill rgb(244,244,245), coral rgb(253,109,109).
    </p>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full text-left text-xs'>
        <thead className='bg-muted/50 text-muted-foreground'>
          <tr>
            {['Site', 'Size', 'Corner', 'Idle', 'Pressed'].map(h => (
              <th key={h} className='px-3 py-2 font-medium'>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {MEASURED.map(m => (
            <tr key={m.site} className='border-t border-border align-top'>
              <td className='px-3 py-2 text-foreground'>{m.site}</td>
              <td className='px-3 py-2 font-mono'>{m.size}</td>
              <td className='px-3 py-2 font-mono'>{m.corner}</td>
              <td className='px-3 py-2'>{m.idle}</td>
              <td className='px-3 py-2'>{m.pressed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

// ---- Rulings (21 Dec) ----------------------------------------------------------------------------

const RULINGS: readonly { key: string; text: string }[] = [
  {
    key: 'Variants',
    text: 'Only default and outline: border at rest → outline, no border → default.',
  },
  {
    key: 'Pressed',
    text: 'The neutral muted fill with ink, in both variants. The one exception is the reaction variant (Reactions tab).',
  },
  {
    key: 'Reactions',
    text: 'Reactions (22 Dec): Toggle-only `reaction` variant, the one exception to neutral pressed; reacted = accent fill + action-colour border (original tokens, 22 Dec).',
  },
  {
    key: 'T3 sizes',
    text: 'The package Button’s size set: xs 24, sm 28, default 32, lg 36, xl 40, and squares icon-xs 24 to icon-xl 40.',
  },
  {
    key: 'T5 states',
    text: 'Muted text at rest, stock hover fill with ink, stock 3px ring in the ring colour, stock 150ms motion.',
  },
  { key: 'T8', text: 'Comment Resolve stays a Toggle: pressed means resolved, one label.' },
  {
    key: 'T9',
    text: 'One dashboard ui/Toggle, logic only: pressed and onPressedChange, one label, optional tooltip, track as data-track-*.',
  },
  {
    key: 'T1',
    text: 'Panel openers migrate as Toggles and keep aria-pressed (changed on the user’s go, 21 Dec).',
  },
  {
    key: 'Status',
    text: 'Migrated 21 Dec and committed (e71a221fe7, f9795b80dd, 860ae5bf57, 100e695c90), reactions on 22 Dec (bf6cc79606): the package Toggle, the logic-only ui/Toggle and 66 Toggle tags on it, 68 sites. All eight pressed-colour groups kept neutral by the user on 23 Dec. Held: the 6 switch-drawn filters and Fast mode. The package sizes came from the Button size pass (e20d869448). Not shot before and after: the call transcript (no call with a transcript) and the error-report mic (no way to reach it in the app).',
  },
];

// ---- Reactions ----------------------------------------------------------------------------------

/** The package's real `reaction` variant. */
const Reaction = ({
  quick,
  pressed,
  readOnly,
}: {
  quick: boolean;
  pressed: boolean;
  readOnly?: boolean;
}): ReactElement => (
  <Toggle
    variant='reaction'
    defaultPressed={pressed}
    disabled={readOnly}
    size={quick ? 'icon-sm' : 'xs'}
    aria-label={quick ? 'Quick reaction' : 'Reaction chip'}
    data-track-category='ComponentsPlayground'
    data-track-name='Reaction sample'
  >
    <span aria-hidden>👍</span>
    {!quick && <span>3</span>}
  </Toggle>
);

const ReactionsTab = (): ReactElement => (
  <div className='flex flex-col gap-4'>
    <p className='text-xs text-muted-foreground'>
      <code>variant=&apos;reaction&apos;</code> is in the package Toggle (committed 22 Dec,
      bf6cc79606), with its classes in a private <code>reactionToggleVariants</code>, not the shared{' '}
      <code>toggleVariants</code>, so ToggleGroup never gets it. User ruling, 22 Dec: reaction
      toggles keep the original tokens. Not reacted: a pill on the muted fill, accent on hover; icon
      sizes keep the Toggle’s square corners and rest transparent. Reacted (
      <code>aria-pressed</code>): <code>bg-accent</code> with a 1px{' '}
      <code>border-action-primary</code> (the theme’s action colour: green in Classic, blue in
      Midnight), and <code>accent/80</code> on hover. The focus ring’s border replaces the action
      border. A read-only (disabled) chip keeps its look and gets no hover. Real sites:{' '}
      <code>xs</code> (24, emoji + count) for the message chip and <code>icon-sm</code> (28 square,
      emoji only) for the hover-bar quick reaction. <code>action-primary</code> is a new package
      token; switch the theme in the header to see it resolve in Midnight.
    </p>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full text-left text-xs'>
        <thead className='bg-muted/50 text-muted-foreground'>
          <tr>
            <th className='px-3 py-2 font-medium'>Site</th>
            <th className='px-3 py-2 font-medium'>Not reacted</th>
            <th className='px-3 py-2 font-medium'>Reacted</th>
            <th className='px-3 py-2 font-medium'>Read-only</th>
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Message reaction chip (xs, emoji + count)', false],
              ['Hover-bar quick reaction (icon-sm, emoji only)', true],
            ] as const
          ).map(([label, quick]) => (
            <tr key={label} className='border-t border-border'>
              <td className='px-3 py-2 text-foreground'>{label}</td>
              <td className='px-3 py-2'>
                <Reaction quick={quick} pressed={false} />
              </td>
              <td className='px-3 py-2'>
                <Reaction quick={quick} pressed />
              </td>
              <td className='px-3 py-2'>
                <Reaction quick={quick} pressed readOnly />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <p className='text-xs text-muted-foreground'>
      Full spec: <code>https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN#reactions</code>.
    </p>
  </div>
);

const RulingList = (): ReactElement => (
  <ul className='flex flex-col gap-2 text-sm'>
    {RULINGS.map(r => (
      <li key={r.key} className='flex gap-3 rounded-lg border border-border p-3'>
        <span className='w-20 shrink-0 font-medium text-foreground'>{r.key}</span>
        <span className='text-muted-foreground'>{r.text}</span>
      </li>
    ))}
  </ul>
);

// ---- Page ---------------------------------------------------------------------------------------

export const TogglePlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Toggle' tokens={TOGGLE_TOKENS} />;
  const notes = (
    <Note>
      shadcn base-nova Toggle on Base UI with the Xyne edits: <code>default</code> and{' '}
      <code>outline</code> variants; the package Button’s size set (xs 24 to xl 40, icon-xs to
      icon-xl); muted text at rest, ink on hover and when pressed; pressed is <code>bg-muted</code>.
      Corners read <code>--theme(--radius-md)</code>. The rest colour is on the Toggle, not in{' '}
      <code>toggleVariants</code>, so ToggleGroup keeps its own look. Plan:{' '}
      <code>https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex min-h-[120px] items-center justify-center'>
          <Toggle
            pressed={s.pressed}
            onPressedChange={v => set('pressed', v)}
            disabled={s.disabled}
            variant={s.variant}
            size={s.size}
            aria-invalid={s.invalid || undefined}
            className={s.className}
            aria-label='Toggle'
            data-track-category='ComponentsPlayground'
            data-track-name='Toggle'
          >
            {s.face !== 'text' && <Bold />}
            {s.face !== 'icon' && s.text}
          </Toggle>
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · the 11 pressed looks, idle and pressed'
      dashboardPreview={
        <span className='max-w-64 text-center text-xs text-muted-foreground'>
          Today’s looks are in the Dashboard usage table below.
        </span>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Toggle props'>
            <ToggleControl label='pressed' checked={s.pressed} onChange={v => set('pressed', v)} />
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
              hint='xs 24, sm 28, default 32, lg 36, xl 40; icon-xs to icon-xl are squares'
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
            />
          </ControlGroup>
          <ControlGroup title='Content'>
            <SelectControl
              label='face'
              value={s.face}
              options={FACES}
              onChange={v => set('face', v)}
            />
            <TextControl label='text' value={s.text} onChange={v => set('text', v)} />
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
              title='Today’s pressed looks, from the plan'
              description='The plan’s 11 looks across the 77 toggles it counted before the migration (98 sites with the buttons and switches it also reviewed), read from code classes, with the mapping as first planned. The tone mappings (C2) were dropped: every pressed state took the neutral fill (21 Dec), and the user kept that on 23 Dec. Today’s column draws each look idle and pressed; the stock column draws the package Toggle with the closest size.'
            >
              <LooksTable looks={LOOKS} plannedLabel='@xyne/ui Toggle' />
            </Block>
          ),
        },
        { id: 'pressed-colour', label: 'Pressed colour → neutral', content: <PressedColourTab /> },
        { id: 'measured', label: 'Measured today', content: <MeasuredTable /> },
        { id: 'reactions', label: 'Reactions', content: <ReactionsTab /> },
        { id: 'rulings', label: 'Rulings', content: <RulingList /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
