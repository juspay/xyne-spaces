import { ReactElement, ReactNode, useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Input } from '@xyne/ui/components/input';
import DashInput from '@/components/ui/Input';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Input playground. @xyne/ui Input (Base UI) as the package has it now: a height-only size scale
 * (xs 24 / sm 28 / default 32 / lg 36 / xl 40), a quiet 2px focus ring at ring/10 and a 2px invalid
 * ring. There is no `flat` look (user ruling O3): the 11 former flat sites use the package Input as it
 * is. ui/Input is now a logic-free pass-through of the package Input. Plan:
 * https://claude.ai/artifact/Fxx4QZJDVqzYEWYqWGqhFm.
 */

const SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;
type InputSize = (typeof SIZES)[number];
const SIZE_PX: Record<InputSize, number> = { xs: 24, sm: 28, default: 32, lg: 36, xl: 40 };

const TYPES = ['text', 'email', 'password', 'number', 'search', 'file'] as const;
type InputType = (typeof TYPES)[number];

interface Settings {
  type: InputType;
  size: InputSize;
  placeholder: string;
  value: string;
  disabled: boolean;
  readOnly: boolean;
  invalid: boolean;
  className: string;
}

const DEFAULTS: Settings = {
  type: 'text',
  size: 'default',
  placeholder: 'Search people',
  value: '',
  disabled: false,
  readOnly: false,
  invalid: false,
  className: '',
};

const toCode = (s: Settings): string => {
  const props = [
    s.type !== 'text' && `type='${s.type}'`,
    s.size !== 'default' && `size='${s.size}'`,
    s.placeholder && `placeholder='${s.placeholder}'`,
    s.value && `defaultValue='${s.value}'`,
    s.disabled && 'disabled',
    s.readOnly && 'readOnly',
    s.invalid && 'aria-invalid',
    s.className && `className='${s.className}'`,
  ].filter(Boolean);
  return [
    "import { Input } from '@xyne/ui/components/input';",
    '',
    `<Input${props.length ? ' ' + props.join(' ') : ''} />`,
  ].join('\n');
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Input reads (packages/xyne-ui/src/components/input/index.tsx). */
export const INPUT_TOKENS: readonly TokenUse[] = [
  { token: 'input', uses: ['border', 'disabled fill (50%)', 'dark fill (30%)'] },
  { token: 'ring', uses: ['focus border', 'focus ring (10%)'] },
  { token: 'destructive', uses: ['invalid border', 'invalid ring (20%)'] },
  { token: 'muted-foreground', uses: ['placeholder'] },
  { token: 'foreground', uses: ['file button text'] },
];

// ---- Pieces -------------------------------------------------------------------------------------

/** The five states the plan compares. Focus and invalid are forced with the classes each look uses. */
const STATES = ['rest', 'filled', 'focus', 'invalid', 'disabled'] as const;
type State = (typeof STATES)[number];

export const OLD_INPUT =
  'h-9 min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base text-foreground transition-[color,box-shadow] outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/10';

/** Focus is forced with the package's own focus classes; invalid and disabled are real props. */
const FOCUS = 'border-ring ring-2 ring-ring/10';

const stockState = (extra = ''): ((st: State) => ReactElement) => {
  const render = (st: State): ReactElement => (
    <Input
      aria-label={st}
      placeholder='Placeholder'
      defaultValue={st === 'filled' ? 'Alex Chen' : undefined}
      aria-invalid={st === 'invalid' || undefined}
      disabled={st === 'disabled'}
      className={cn('w-40', extra, st === 'focus' && FOCUS)}
    />
  );
  return render;
};

/** The old dashboard ui/Input (36px, rounded-md, no invalid style), kept to show what changed. */
const beforeState = (st: State): ReactElement => (
  <input
    aria-label={st}
    placeholder='Placeholder'
    defaultValue={st === 'filled' ? 'Alex Chen' : undefined}
    disabled={st === 'disabled'}
    data-track-category='ComponentsPlayground'
    data-track-name='Old input sample'
    className={cn(
      OLD_INPUT,
      'w-40 opacity-60',
      st === 'focus' && 'border-ring ring-2 ring-ring/10',
    )}
  />
);

const StatesGrid = (): ReactElement => (
  <div className='flex flex-col gap-3'>
    <p className='text-xs text-muted-foreground'>
      The package Input in the five states, with the quiet 2px focus ring (ring/10) and the 2px
      invalid ring (destructive/20). Focus is forced with the same classes; invalid and disabled are
      real props. The old ui/Input is dimmed for comparison; it had no invalid style.
    </p>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full text-left text-xs'>
        <thead className='bg-muted/50 text-muted-foreground'>
          <tr>
            <th className='px-3 py-2 font-medium'>Look</th>
            {STATES.map(st => (
              <th key={st} className='px-3 py-2 font-medium'>
                {st}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Package Input (live at the sites)', stockState()],
              ['Before: old ui/Input', beforeState],
            ] as const
          ).map(([label, render]) => (
            <tr key={label} className='border-t border-border'>
              <td className='px-3 py-2 text-foreground'>{label}</td>
              {STATES.map(st => (
                <td key={st} className='px-3 py-2'>
                  {render(st)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

/** A password field that starts revealed: clicks the package's own eye button once after mount. */
export const RevealedInput = ({ size }: { size: InputSize }): ReactElement => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const btn = box.current?.querySelector<HTMLButtonElement>('button[aria-pressed=false]');
    btn?.click();
  }, []);
  return (
    <div ref={box}>
      <Input
        type='password'
        size={size}
        aria-label={`${size} revealed`}
        defaultValue='hunter2-secret'
        className='w-48'
      />
    </div>
  );
};

const PasswordTab = (): ReactElement => (
  <div className='flex flex-col gap-3'>
    <p className='text-xs text-muted-foreground'>
      Every <code>type=&apos;password&apos;</code> package Input draws the stock InputGroup with an
      end eye button (EyeOn / EyeOff from @xyne/icons). The button keeps a fixed “Show password”
      label with <code>aria-pressed</code> for its state. A click switches the field between
      password and text and keeps focus and the caret in the field; the field returns to password
      before its form submits. <code>revealable=&#123;false&#125;</code> draws a plain field;{' '}
      <code>revealButtonProps</code> passes attributes such as <code>data-track-*</code> to the
      button. In password mode <code>className</code> styles the group, the box you see. Heights
      stay xs 24 to xl 40; xs gets a 20px button. Keyboard focus reaches the button and Space
      toggles it. Switch the theme in the header to see Midnight.
    </p>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full text-left text-xs'>
        <thead className='bg-muted/50 text-muted-foreground'>
          <tr>
            <th className='px-3 py-2 font-medium'>Size</th>
            {['hidden', 'revealed', 'disabled', 'aria-invalid', 'revealable={false}'].map(h => (
              <th key={h} className='px-3 py-2 font-medium'>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SIZES.map(size => (
            <tr key={size} className='border-t border-border'>
              <td className='px-3 py-2 font-mono text-muted-foreground'>
                {size} · {SIZE_PX[size]}
              </td>
              <td className='px-3 py-2'>
                <Input
                  type='password'
                  size={size}
                  aria-label={`${size} hidden`}
                  defaultValue='hunter2-secret'
                  className='w-48'
                />
              </td>
              <td className='px-3 py-2'>
                <RevealedInput size={size} />
              </td>
              <td className='px-3 py-2'>
                <Input
                  type='password'
                  size={size}
                  disabled
                  aria-label={`${size} disabled`}
                  defaultValue='hunter2-secret'
                  className='w-48'
                />
              </td>
              <td className='px-3 py-2'>
                <Input
                  type='password'
                  size={size}
                  aria-invalid
                  aria-label={`${size} invalid`}
                  defaultValue='hunter2-secret'
                  className='w-48'
                />
              </td>
              <td className='px-3 py-2'>
                <Input
                  type='password'
                  size={size}
                  revealable={false}
                  aria-label={`${size} plain`}
                  defaultValue='hunter2-secret'
                  className='w-48'
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

const SizesGrid = (): ReactElement => (
  <div className='flex flex-col gap-3'>
    <p className='text-xs text-muted-foreground'>
      The height-only size scale on the package Button’s heights: xs 24, sm 28, default 32, lg 36,
      xl 40. Corners, padding and text stay stock at every size. The old ui/Input was a fixed 36px,
      which is now <code>size=&apos;lg&apos;</code>.
    </p>
    <div className='flex flex-col gap-2 rounded-lg border border-border p-4'>
      {SIZES.map(size => (
        <div key={size} className='flex items-center gap-3'>
          <span className='w-24 font-mono text-xs text-muted-foreground'>
            {size} · {SIZE_PX[size]}
          </span>
          <Input size={size} aria-label={size} placeholder='Placeholder' className='w-56' />
          <Input
            size={size}
            aria-label={`${size} filled`}
            defaultValue='Alex Chen'
            aria-invalid
            className='w-40'
          />
        </div>
      ))}
    </div>
  </div>
);

export const Group = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex h-9 w-56 items-center gap-2 rounded-md border border-input px-3 text-sm'>
    {children}
  </div>
);

const LOOKS: Look[] = [
  {
    id: 'boxed',
    name: 'Boxed field',
    where:
      '225 Input tags in 124 files: lg 122, xl 59, default 15 (and 19 with no size), sm 7, xs 3',
    migrated: 'pass-through',
    today: (
      <>
        <DashInput aria-label='Boxed' placeholder='Name' className='w-56' />
        <input
          aria-label='Boxed before'
          placeholder='Name'
          data-track-category='ComponentsPlayground'
          data-track-name='Old input sample'
          className={cn(OLD_INPUT, 'w-56 opacity-60')}
        />
      </>
    ),
    planned: <Input aria-label='Boxed' placeholder='Name' className='w-56' />,
    mapping: '<Input />',
    note: 'ui/Input is now the package Input: 8px corners, px-2.5, 2px focus ring at ring/10, 2px invalid ring. Its own default is 32px; the sites that were 36px pass size lg. The dimmed row is the old 36px, rounded-md, px-3 look.',
  },
  {
    id: 'group-search',
    name: 'Input-group search',
    where: '68 sites (21 Dec scan): a search icon and a borderless field in a shared box',
    today: (
      <Group>
        <Search className='size-4 text-muted-foreground' />
        <span className='text-muted-foreground'>Search</span>
      </Group>
    ),
    planned: <Input aria-label='Search' placeholder='Search' className='w-56' />,
    mapping:
      'InputGroup (the package has it since f8cd987f10; today only the password eye uses it)',
    note: 'Not migrated: still hand-made at 68 sites. Drawn from the inventory description; the planned side shows the plain field, not an InputGroup.',
  },
  {
    id: 'inline',
    name: 'Borderless inline edit',
    where: '56 sites (21 Dec scan): no border or fill, text edited in place',
    today: (
      <input
        aria-label='Inline'
        defaultValue='Untitled ticket'
        data-track-category='ComponentsPlayground'
        data-track-name='Inline edit sample'
        className='w-56 bg-transparent text-sm outline-hidden'
      />
    ),
    planned: (
      <Input
        aria-label='Inline'
        defaultValue='Untitled ticket'
        className='w-56 border-transparent'
      />
    ),
    mapping: '<Input className="border-transparent …"> (per site)',
    note: 'Not migrated: the 56 inline fields are still raw inputs.',
  },
  {
    id: 'number',
    name: 'Number',
    where: '5 Input tags on the package; about 17 raw type=number inputs are still to move',
    migrated: 'pass-through',
    today: <DashInput aria-label='Number' type='number' defaultValue={4} className='w-24' />,
    planned: <Input aria-label='Number' type='number' defaultValue={4} className='w-24' />,
    mapping: '<Input type="number" />',
  },
  {
    id: 'search-plain',
    name: 'Search without icon',
    where: '2 Input tags on the package; about 18 raw plain search boxes are still to move',
    migrated: 'pass-through',
    today: <DashInput aria-label='Search' type='search' placeholder='Search…' className='w-56' />,
    planned: <Input aria-label='Search' type='search' placeholder='Search…' className='w-56' />,
    mapping: '<Input type="search" />',
  },
  {
    id: 'group-affix',
    name: 'Input-group prefix or suffix',
    where: '11 sites (21 Dec scan): a text prefix or suffix inside the box',
    today: (
      <Group>
        <span className='text-muted-foreground'>https://</span>
        <span>xyne.ai</span>
      </Group>
    ),
    planned: <Input aria-label='Url' defaultValue='xyne.ai' className='w-56' />,
    mapping: 'InputGroup with addons (in the package, not yet used for prefixes or suffixes)',
    note: 'Not migrated: still hand-made at 11 sites.',
  },
  {
    id: 'composer',
    name: 'Composer (InputBox)',
    where: '8 sites: out of scope',
    today: (
      <span className='text-xs text-muted-foreground'>
        InputBox: not part of the Input migration
      </span>
    ),
    planned: <span className='text-xs text-muted-foreground'>—</span>,
    mapping: '—',
  },
];

export const DECISIONS: Decision[] = [
  {
    title: 'O3 · Use the package Input, no flat look — ruled by the user',
    detail:
      'The package Input has no variant prop and there is no flat look. The 11 sites that used flat take the package Input as it is: no bg-background, no rounded-[10px].',
    options: [
      {
        label: 'Applied: the package Input at every site',
        preview: <Input aria-label='Package input' placeholder='Package Input' className='w-48' />,
      },
    ],
  },
  {
    title:
      'in1 and in2 · Sdlc Title/Folder and Preferences change-password: 40px — ruled A (23 Dec)',
    detail:
      'The two 38px New Research page fields and the three 38px change-password fields round up to 40px (xl). The Preferences fields get the package eye.',
    options: [
      {
        label: 'Applied: keep 40px (xl)',
        preview: <Input aria-label='xl' size='xl' placeholder='40px (xl)' className='w-48' />,
      },
      {
        label: 'Not taken: back to 38px',
        note: 'Off the scale; would need a one-off height class.',
      },
    ],
  },
  {
    title: 'in3 · Round in-between heights up to the scale — ruled A (23 Dec)',
    detail: '79 fields: 38 to 40, 34 to 36, 30 to 32; 44px and taller snap to 40.',
    options: [
      {
        label: 'Applied: nearest scale size',
        preview: (
          <div className='flex flex-col gap-2'>
            <Input aria-label='xl' size='xl' placeholder='40px (xl)' className='w-48' />
            <Input aria-label='lg' size='lg' placeholder='36px (lg)' className='w-48' />
            <Input
              aria-label='default'
              size='default'
              placeholder='32px (default)'
              className='w-48'
            />
          </div>
        ),
      },
      { label: 'Not taken: keep old heights on named fields', note: 'One-off class per field.' },
    ],
  },
  {
    title: 'in4 · Package look on all 91 own-look fields — ruled A (23 Dec)',
    detail: '8px corners, transparent fill, grey border, 2px focus ring.',
    options: [
      {
        label: 'Applied: package look everywhere',
        preview: <Input aria-label='Package look' placeholder='Package look' className='w-48' />,
      },
      { label: 'Not taken: keep own looks on named sites', note: 'Each would get its own class.' },
    ],
  },
  {
    title: 'in5 · Eye on sign-in and sign-up passwords — ruled A (23 Dec)',
    detail: 'Every password field shows the eye, login included; it adds one Tab stop.',
    options: [
      {
        label: 'Applied: eye on all password fields',
        preview: (
          <Input
            aria-label='Password'
            type='password'
            defaultValue='hunter2-secret'
            className='w-48'
          />
        ),
      },
      { label: 'Not taken: no eye on login', note: 'Pass revealable={false} on those fields.' },
    ],
  },
  {
    title: 'in6 · Past date-time: red border only — ruled A (23 Dec)',
    detail:
      'The hours and minutes boxes show the package red border and 2px ring with no red fill or text.',
    options: [
      {
        label: 'Applied: package look',
        preview: (
          <Input
            aria-label='Past'
            size='xl'
            defaultValue='03'
            aria-invalid
            className='w-14 text-center'
          />
        ),
      },
      { label: 'Not taken: bring the red fill back', note: 'A class on the two time boxes.' },
    ],
  },
  {
    title: 'in7 · No read-only look in the package — ruled A (23 Dec)',
    detail:
      'The system-managed skill name keeps its grey fill and muted text through classes on the site.',
    options: [
      {
        label: 'Applied: the site keeps its own',
        preview: (
          <Input
            aria-label='Read-only'
            size='xl'
            readOnly
            defaultValue='skill-name'
            className='w-48 cursor-default bg-muted text-muted-foreground'
          />
        ),
      },
      { label: 'Not taken: add a read-only look to the package', note: 'Would need new classes.' },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const InputPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Input' tokens={INPUT_TOKENS} />;
  const notes = (
    <Note>
      The package Input (Base UI) is shadcn’s with two documented Xyne edits: a height-only size
      scale (<code>xs</code> 24, <code>sm</code> 28, <code>default</code> 32, <code>lg</code> 36,{' '}
      <code>xl</code> 40; corners, padding and text stay stock) and a quieter focus ring, 2px at{' '}
      <code>ring/10</code> (stock: 3px at 50%), plus a 2px <code>aria-invalid</code> ring at{' '}
      <code>destructive/20</code>. There is no <code>flat</code> look (O3): the 11 former flat sites
      use the package Input as it is. ui/Input is a logic-free pass-through of the package Input.
      Plan: <code>https://claude.ai/artifact/Fxx4QZJDVqzYEWYqWGqhFm</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex min-h-[120px] items-center justify-center'>
          <Input
            type={s.type}
            size={s.size}
            placeholder={s.placeholder}
            defaultValue={s.value}
            disabled={s.disabled}
            readOnly={s.readOnly}
            aria-invalid={s.invalid || undefined}
            aria-label='Input'
            className={cn('w-64', s.className)}
          />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard · @/components/ui/Input, a pass-through of the package Input'
      dashboardPreview={
        <div className='flex min-h-[120px] items-center justify-center'>
          <DashInput
            type={s.type}
            size={s.size}
            placeholder={s.placeholder}
            defaultValue={s.value}
            disabled={s.disabled}
            readOnly={s.readOnly}
            aria-invalid={s.invalid || undefined}
            aria-label='Dashboard input'
            className={cn('w-64', s.className)}
          />
        </div>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Input props'>
            <SelectControl
              label='type'
              value={s.type}
              options={TYPES}
              onChange={v => set('type', v)}
            />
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
            <TextControl label='defaultValue' value={s.value} onChange={v => set('value', v)} />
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
              title='Input looks, from the plan'
              description='Looks at HEAD a1fb4079d3. The boxed, number and search looks are the real ui/Input, now the package Input at 225 tags in 124 files (including 115 raw boxed inputs moved in batch 2, 22 Dec). The input-group, prefix and suffix and inline looks are drawn from the inventory: the package InputGroup exists but only the password eye uses it, so about 200 raw inputs are still to move. Textarea is a separate migration.'
            >
              <LooksTable looks={LOOKS} plannedLabel='@xyne/ui Input' />
            </Block>
          ),
        },
        { id: 'sizes', label: 'Sizes', content: <SizesGrid /> },
        { id: 'password', label: 'Password', content: <PasswordTab /> },
        { id: 'states', label: 'States', content: <StatesGrid /> },
        { id: 'decisions', label: 'Decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
