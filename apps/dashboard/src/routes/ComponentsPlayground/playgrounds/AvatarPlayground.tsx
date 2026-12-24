import { ReactElement, ReactNode, useState } from 'react';
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
} from '@xyne/ui/components/avatar';
import { getAvatarColorClassNames } from '@/components/ui/Avatar/Avatar';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Avatar playground. Stock @xyne/ui Avatar (Base UI) with its image, fallback, badge and group
 * parts, and a control for every prop. Shape, fallback colour and presence are open decisions, so
 * they are options here, stock by default. With "Dashboard usage" on, today's ui/Avatar is drawn next to it from its exact markup (the real component needs the app’s auth providers, which this route sits outside) and the sections show the plan's six looks
 * (https://claude.ai/artifact/5pvAWL78SJG8N1ytovLoWF).
 */

const SIZES = ['sm', 'default', 'lg'] as const;
type Size = (typeof SIZES)[number];
const SHAPES = ['stock: round', 'today: square rounded-sm'] as const;
type Shape = (typeof SHAPES)[number];
const FILLS = ['stock: muted', 'today: user palette'] as const;
type Fill = (typeof FILLS)[number];
const BADGES = [
  'none',
  'stock: AvatarBadge',
  'today: presence online',
  'today: presence away',
] as const;
type Badge = (typeof BADGES)[number];

interface Settings {
  size: Size;
  initials: string;
  image: boolean;
  className: string;
  shape: Shape;
  fill: Fill;
  badge: Badge;
  ring: boolean;
}

const DEFAULTS: Settings = {
  size: 'default',
  initials: 'P',
  image: false,
  className: '',
  shape: SHAPES[0],
  fill: FILLS[0],
  badge: BADGES[0],
  ring: true,
};

const SIZE_PX: Record<Size, number> = { sm: 24, default: 32, lg: 40 };

// A local picture, so the page never fetches an image.
const PICTURE = `data:image/svg+xml;utf8,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#f6c9a8'/><stop offset='1' stop-color='#c98a6a'/></linearGradient></defs><rect width='64' height='64' fill='#d9e4ef'/><circle cx='32' cy='26' r='12' fill='url(#g)'/><path d='M10 64c2-14 12-20 22-20s20 6 22 20z' fill='#5b7a99'/></svg>",
)}`;

// Users for the looks; the colour comes from today's real hash (getAvatarColorClassNames).
const PEOPLE = [
  { id: 'u-priya-shah', name: 'Priya' },
  { id: 'u-alex-chen', name: 'Alex' },
  { id: 'u-sam-ortiz', name: 'Sam' },
  { id: 'u-mira-k', name: 'Mira' },
  { id: 'u-jon-b', name: 'Jon' },
] as const;
const palette = (id: string): string => {
  const c = getAvatarColorClassNames(id);
  return cn(c.bg, c.text);
};

// ---- Today's chip, drawn with ui/Avatar's exact classes and presence-dot geometry ---------------

type DashSize = 'xs' | 'sm' | 'rg' | 'md' | 'lg' | 'xl' | 'big';
const DASH_SIZE: Record<
  DashSize,
  { box: string; text: string; px: number; dot: [number, number] }
> = {
  xs: { box: 'size-4', text: 'text-[8px]', px: 16, dot: [3, 1] },
  sm: { box: 'size-5', text: 'text-[10px]', px: 20, dot: [4, 1.5] },
  rg: { box: 'w-[30px] h-[30px]', text: 'text-xs', px: 30, dot: [5, 2] },
  md: { box: 'size-8', text: 'text-sm', px: 32, dot: [5, 2] },
  lg: { box: 'size-12', text: 'text-base', px: 48, dot: [6, 2] },
  xl: { box: 'size-16', text: 'text-lg', px: 64, dot: [7, 3] },
  big: { box: 'w-[216px] h-[216px]', text: 'text-6xl', px: 216, dot: [9, 4] },
};

/** ui/Avatar.tsx's markup for a user, without its data hooks. */
const Today = ({
  id,
  name,
  size = 'md',
  rounded = false,
  presence,
  className,
  picture = false,
}: {
  id: string;
  name: string;
  size?: DashSize;
  rounded?: boolean;
  presence?: 'online' | 'away';
  className?: string;
  picture?: boolean;
}): ReactElement => {
  const d = DASH_SIZE[size];
  const [radius, stroke] = d.dot;
  const core = radius - stroke / 2;
  const cut = core + stroke * 1.5;
  const svg = (cut + 1) * 2;
  const off = -(svg / 2) + 2;
  const mask = `radial-gradient(circle at calc(100% - 2px) calc(100% - 2px), transparent ${cut}px, #000 ${cut + 0.5}px)`;
  const round = rounded ? 'rounded-full' : '';
  return (
    <span className={cn('relative inline-flex shrink-0 rounded-sm', d.box, round, className)}>
      <span
        data-look
        className={cn(
          'relative flex size-full shrink-0 items-center justify-center overflow-hidden rounded-[inherit]',
          palette(id),
          d.text,
          round,
        )}
        style={presence ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      >
        {picture ? (
          <img src={PICTURE} alt={name} className={cn('aspect-square size-full', round)} />
        ) : (
          name[0]
        )}
      </span>
      {presence && (
        <svg
          width={svg}
          height={svg}
          className='pointer-events-none absolute'
          style={{ bottom: off, right: off }}
        >
          {presence === 'online' ? (
            <circle cx={svg / 2} cy={svg / 2} r={core} fill='var(--status-success)' />
          ) : (
            <circle
              cx={svg / 2}
              cy={svg / 2}
              r={core - stroke / 4}
              fill='none'
              stroke='var(--avatar-ring, hsl(var(--muted-foreground)))'
              strokeWidth={stroke / 2}
            />
          )}
        </svg>
      )}
    </span>
  );
};

/** The stock Avatar, styled the way the plan's wrapper keeps today's look. */
const Kept = ({
  id,
  name,
  box,
  text,
  square = 'rounded-sm',
  rounded = false,
  picture = false,
}: {
  id: string;
  name: string;
  box: string;
  text: string;
  square?: string;
  rounded?: boolean;
  picture?: boolean;
}): ReactElement => {
  const shape = rounded ? '' : cn(square, 'after:rounded-[inherit]');
  return (
    <Avatar className={cn(box, shape)}>
      {picture && (
        <AvatarImage src={PICTURE} alt={name} className={rounded ? '' : 'rounded-[inherit]'} />
      )}
      <AvatarFallback className={cn(palette(id), text, rounded ? '' : 'rounded-[inherit]')}>
        {name[0]}
      </AvatarFallback>
    </Avatar>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Avatar reads (packages/xyne-ui/src/components/avatar/index.tsx). */
export const AVATAR_TOKENS: readonly TokenUse[] = [
  { token: 'muted', uses: ['fallback fill', 'group count fill'] },
  { token: 'muted-foreground', uses: ['fallback initials', 'group count text'] },
  { token: 'border', uses: ['1px inner ring (after:, mix-blend-darken)'] },
  { token: 'background', uses: ['badge ring', 'group: 2px ring between avatars'] },
  { token: 'primary', uses: ['AvatarBadge fill'] },
  { token: 'primary-foreground', uses: ['AvatarBadge icon'] },
  {
    token: 'status-success',
    uses: [],
    dormant: 'today’s online dot (raw var, not hsl)',
  },
  {
    token: 'avatar-ring',
    uses: [],
    dormant: 'today’s away / offline ring; sidebar uses --sidebar-avatar-ring',
  },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const Row = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='flex items-center gap-2.5'>{children}</span>
);

export const LOOKS: readonly Look[] = [
  {
    id: 'square',
    name: 'Square chip (default)',
    where:
      '144 sites · menus, pickers, chips, ticket cards · rounded-sm 4px; xs 16 / sm 20 / rg 30 / md 32 / lg 48; letter on a 30-colour palette hashed from userId',
    today: (
      <Row>
        <Today {...PEOPLE[0]} size='xs' />
        <Today {...PEOPLE[1]} size='sm' />
        <Today {...PEOPLE[2]} size='rg' />
        <Today {...PEOPLE[3]} size='md' />
        <Today {...PEOPLE[4]} size='lg' picture />
      </Row>
    ),
    planned: (
      <Row>
        <Kept {...PEOPLE[0]} box='size-4' text='text-[8px]' />
        <Kept {...PEOPLE[1]} box='size-5' text='text-[10px]' />
        <Kept {...PEOPLE[2]} box='size-[30px]' text='text-xs' />
        <Kept {...PEOPLE[3]} box='size-8' text='text-sm' />
        <Kept {...PEOPLE[4]} box='size-12' text='text-base' picture />
      </Row>
    ),
    mapping:
      "wrapper <UserAvatar userId size='xs'…'big'> on Avatar + AvatarImage + AvatarFallback; palette and shape via className",
    note: 'Stock adds a 1px after: ring the square chip doesn’t have today (decision: ring).',
    undecided: true,
  },
  {
    id: 'presence',
    name: 'Presence avatar',
    where:
      '30 sites · DM list rg 36px rounded-[9px], sidebar profile md, user hover card xl · dot cut into the avatar by a radial-gradient mask',
    today: (
      <Row>
        <Today {...PEOPLE[0]} size='rg' presence='online' className='size-9 rounded-[9px]' />
        <Today {...PEOPLE[1]} size='md' presence='away' />
        <Today {...PEOPLE[2]} size='xl' presence='online' />
      </Row>
    ),
    planned: (
      <Row>
        <Avatar className='size-9 rounded-[9px] after:rounded-[inherit]'>
          <AvatarFallback className={cn(palette(PEOPLE[0].id), 'rounded-[inherit] text-xs')}>
            P
          </AvatarFallback>
          <AvatarBadge className='bg-status-success' />
        </Avatar>
        <Avatar size='lg' className='rounded-sm after:rounded-[inherit]'>
          <AvatarFallback className={cn(palette(PEOPLE[1].id), 'rounded-[inherit]')}>
            A
          </AvatarFallback>
          <AvatarBadge />
        </Avatar>
      </Row>
    ),
    mapping: 'keep the cut-out dot in the wrapper, or AvatarBadge (decision: presence)',
    note: 'Planned column shows the AvatarBadge option: a ringed dot on top, not cut in. Stock badge is coral (primary).',
    undecided: true,
  },
  {
    id: 'row',
    name: 'Row avatar',
    where: '24 sites · message bubbles, members lists, role members · md 32 rounded-md',
    today: (
      <Row>
        <Today {...PEOPLE[3]} size='md' className='rounded-md' />
        <span className='text-sm text-foreground'>Mira · Admin</span>
      </Row>
    ),
    planned: (
      <Row>
        <Kept {...PEOPLE[3]} box='size-8' text='text-sm' square='rounded-md' />
        <span className='text-sm text-foreground'>Mira · Admin</span>
      </Row>
    ),
    mapping: "className='rounded-md'",
    undecided: true,
  },
  {
    id: 'stack',
    name: 'Stack',
    where:
      '21 sites · AvatarGroup / AvatarStackItem: circle or square (rounded-[4px] border-2 border-background), overlap, +N on bg-muted; group-DM diagonal (two 24px)',
    today: (
      <Row>
        <span className='flex items-center -space-x-1.5'>
          {PEOPLE.slice(0, 3).map(p => (
            <span key={p.id} className='overflow-hidden rounded-[4px] border-2 border-background'>
              <Today {...p} size='md' />
            </span>
          ))}
          <span className='flex size-9 items-center justify-center rounded-[4px] border-2 border-background bg-muted text-sm text-muted-foreground'>
            +2
          </span>
        </span>
        <span className='relative size-10 shrink-0'>
          <span className='absolute top-0 left-0 size-6 overflow-hidden rounded-md ring-1 ring-background'>
            <Today {...PEOPLE[1]} size='sm' className='size-6 rounded-none' />
          </span>
          <span className='absolute right-0 bottom-0 z-10 size-6 overflow-hidden rounded-md ring-1 ring-background'>
            <Today {...PEOPLE[2]} size='sm' className='size-6 rounded-none' />
          </span>
        </span>
      </Row>
    ),
    planned: (
      <AvatarGroup>
        {PEOPLE.slice(0, 3).map(p => (
          <Avatar key={p.id}>
            <AvatarFallback className={palette(p.id)}>{p.name[0]}</AvatarFallback>
          </Avatar>
        ))}
        <AvatarGroupCount>+2</AvatarGroupCount>
      </AvatarGroup>
    ),
    mapping:
      'AvatarGroup + AvatarGroupCount; square stacks and the group-DM diagonal stay in the wrapper',
    note: 'Planned column is stock (round, 2px background ring, -8px overlap) to show the difference.',
    undecided: true,
  },
  {
    id: 'large',
    name: 'Large',
    where: '7 sites · profile header big 216 rounded-xl, profile panel xl 64',
    today: (
      <Row>
        <Today {...PEOPLE[0]} size='xl' picture />
        <Today {...PEOPLE[1]} size='big' className='size-24 rounded-xl text-4xl' />
      </Row>
    ),
    planned: (
      <Row>
        <Kept {...PEOPLE[0]} box='size-16' text='text-lg' picture />
        <Kept {...PEOPLE[1]} box='size-24' text='text-4xl' square='rounded-xl' />
      </Row>
    ),
    mapping: "size='xl' | 'big'; big is drawn at 96px here (216 today) to fit the table",
    undecided: true,
  },
  {
    id: 'round',
    name: 'Round variant',
    where: 'the rounded prop on any of the above · 79 sites round vs 124 square',
    today: (
      <Row>
        <Today {...PEOPLE[2]} size='sm' rounded />
        <Today {...PEOPLE[3]} size='md' rounded />
        <Today {...PEOPLE[4]} size='md' rounded picture />
      </Row>
    ),
    planned: (
      <Row>
        <Kept {...PEOPLE[2]} box='size-5' text='text-[10px]' rounded />
        <Kept {...PEOPLE[3]} box='size-8' text='text-sm' rounded />
        <Kept {...PEOPLE[4]} box='size-8' text='text-sm' rounded picture />
      </Row>
    ),
    mapping: 'stock shape; rounded prop drops if round becomes the default',
    undecided: true,
  },
];

// ---- Open decisions -----------------------------------------------------------------------------

export const DECISIONS: readonly Decision[] = [
  {
    title: 'Round or square by default',
    detail: '79 sites round, 124 square today.',
    options: [
      {
        label: 'Square rounded-sm, round by prop (today)',
        preview: <Kept {...PEOPLE[0]} box='size-8' text='text-sm' />,
      },
      {
        label: 'Round (stock)',
        preview: <Kept {...PEOPLE[0]} box='size-8' text='text-sm' rounded />,
      },
    ],
  },
  {
    title: 'Sizes · decided by the user, 21 Dec (rule A)',
    detail:
      'Package gains 16, 20, 64 and 216 next to stock 24 / 32 / 40; 30 merges into 32; 48 stays for its 4 profile-header sites. Box corners and states follow stock; the Avatar’s shape is not part of this ruling. Not in the package yet, so the extra sizes are drawn here with a size class on the default Avatar. The square default stays, and round vs square is still open with the user (see the first decision).',
    options: [
      {
        label: 'Decided: 16 / 20 / 24 / 32 / 40 / 48 / 64 / 216 (216 drawn at 96 here)',
        preview: (
          <Row>
            {(
              [
                ['size-4', 'text-[8px]', 'A'],
                ['size-5', 'text-[10px]', 'A'],
                ['size-6', 'text-xs', 'A'],
                ['size-8', 'text-sm', 'A'],
                ['size-10', 'text-sm', 'A'],
                ['size-12', 'text-base', 'A'],
                ['size-16', 'text-lg', 'A'],
                ['size-24', 'text-4xl', 'A'],
              ] as const
            ).map(([box, text, letter]) => (
              <Avatar key={box} className={box}>
                <AvatarFallback className={cn(palette(PEOPLE[1].id), text)}>
                  {letter}
                </AvatarFallback>
              </Avatar>
            ))}
          </Row>
        ),
      },
    ],
  },
  {
    title: 'Presence: cut-out dot or AvatarBadge',
    options: [
      {
        label: 'Today’s cut-out dot',
        preview: <Today {...PEOPLE[2]} size='md' presence='online' />,
      },
      {
        label: 'Stock AvatarBadge (coral)',
        preview: (
          <Avatar>
            <AvatarFallback className={palette(PEOPLE[2].id)}>S</AvatarFallback>
            <AvatarBadge />
          </Avatar>
        ),
      },
      {
        label: 'AvatarBadge in status-success',
        preview: (
          <Avatar>
            <AvatarFallback className={palette(PEOPLE[2].id)}>S</AvatarFallback>
            <AvatarBadge className='bg-status-success' />
          </Avatar>
        ),
      },
    ],
  },
  {
    title: '1px inner ring',
    options: [
      {
        label: 'Keep stock’s after: ring',
        preview: <Kept {...PEOPLE[3]} box='size-8' text='text-sm' picture />,
      },
      {
        label: 'Drop it (today)',
        preview: (
          <Avatar className='rounded-sm after:hidden'>
            <AvatarImage src={PICTURE} alt='Mira' className='rounded-[inherit]' />
          </Avatar>
        ),
      },
    ],
  },
  {
    title: 'Fallback palette',
    detail: 'Today hashes userId into 30 classes (one is bg-muted); stock is muted for everyone.',
    options: [
      {
        label: 'Keep the 30-colour palette',
        preview: (
          <Row>
            {PEOPLE.map(p => (
              <Today key={p.id} {...p} size='md' rounded />
            ))}
          </Row>
        ),
      },
      {
        label: 'Stock muted',
        preview: (
          <Row>
            {PEOPLE.map(p => (
              <Avatar key={p.id}>
                <AvatarFallback>{p.name[0]}</AvatarFallback>
              </Avatar>
            ))}
          </Row>
        ),
      },
    ],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, box] = useMeasured(
    el => {
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius);
      return {
        w: el.getBoundingClientRect().width,
        r: r >= el.getBoundingClientRect().width / 2 ? 'full' : `${px(r)}`,
      };
    },
    root => root.querySelector<HTMLElement>('[data-slot=avatar], [data-look]'),
  );
  return (
    <div className='flex flex-col items-center gap-3'>
      <div ref={ref} className='flex'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>
        {box ? `${px(box.w)} · radius ${box.r}` : '–'}
      </span>
    </div>
  );
};

const avatarClass = (s: Settings): string =>
  cn(
    s.shape === SHAPES[1] && 'rounded-sm after:rounded-[inherit]',
    !s.ring && 'after:hidden',
    s.className,
  );
const innerClass = (s: Settings): string => cn(s.shape === SHAPES[1] && 'rounded-[inherit]');

const toCode = (s: Settings): string => {
  const root = [
    s.size !== 'default' && `size='${s.size}'`,
    avatarClass(s) && `className='${avatarClass(s)}'`,
  ]
    .filter(Boolean)
    .join(' ');
  const fb = cn(innerClass(s), s.fill === FILLS[1] && palette(PEOPLE[0].id));
  return [
    "import { Avatar, AvatarBadge, AvatarFallback, AvatarImage } from '@xyne/ui/components/avatar';",
    '',
    `<Avatar${root ? ` ${root}` : ''}>`,
    ...(s.image ? ["  <AvatarImage src={url} alt='Priya' />"] : []),
    `  <AvatarFallback${fb ? ` className='${fb}'` : ''}>${s.initials}</AvatarFallback>`,
    ...(s.badge === BADGES[1] ? ['  <AvatarBadge />'] : []),
    '</Avatar>',
    ...(s.shape !== SHAPES[0] || s.fill !== FILLS[0] || s.badge.startsWith('today') || !s.ring
      ? ['', '// Previewing undecided options, not decided.']
      : []),
  ].join('\n');
};

export const AvatarPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const presence = s.badge === BADGES[2] ? 'online' : s.badge === BADGES[3] ? 'away' : undefined;
  const dotMask =
    presence &&
    `radial-gradient(circle at calc(100% - 2px) calc(100% - 2px), transparent 7px, #000 7.5px)`;

  const tokens = <TokensTable component='Avatar' tokens={AVATAR_TOKENS} />;
  const notes = (
    <Note>
      Stock shadcn base-nova Avatar on Base UI: always round, sizes sm 24 / default 32 / lg 40, a
      1px <code>border</code> ring drawn with <code>after:</code> and <code>mix-blend-darken</code>,
      a <code>muted</code> fallback with <code>muted-foreground</code> initials, a coral{' '}
      <code>AvatarBadge</code>, and <code>AvatarGroup</code> / <code>AvatarGroupCount</code> with a
      2px <code>background</code> ring and -8px overlap. Today’s ui/Avatar (Radix) is a square{' '}
      <code>rounded-sm</code> chip in seven sizes, a one-letter initial on a 30-colour palette
      hashed from the user id, and a presence dot cut into the avatar with a mask. The plan keeps
      today’s look through a wrapper; sizes are decided (16 / 20 / 24 / 32 / 40 / 48 / 64 / 216,
      user ruling 21 Dec); round vs square, presence, ring and palette are open. The looks use the
      real hash with made-up ids. Plan:{' '}
      <code>https://claude.ai/artifact/5pvAWL78SJG8N1ytovLoWF</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Measured key={JSON.stringify(s)}>
          <span className='relative inline-flex'>
            <Avatar
              size={s.size}
              className={avatarClass(s)}
              style={dotMask ? { maskImage: dotMask, WebkitMaskImage: dotMask } : undefined}
            >
              {s.image && <AvatarImage src={PICTURE} alt='Priya' className={innerClass(s)} />}
              <AvatarFallback
                className={cn(innerClass(s), s.fill === FILLS[1] && palette(PEOPLE[0].id))}
              >
                {s.initials}
              </AvatarFallback>
              {s.badge === BADGES[1] && <AvatarBadge />}
            </Avatar>
            {presence && (
              <svg
                width={14}
                height={14}
                className='pointer-events-none absolute'
                style={{ bottom: -5, right: -5 }}
              >
                {presence === 'online' ? (
                  <circle cx={7} cy={7} r={4} fill='var(--status-success)' />
                ) : (
                  <circle
                    cx={7}
                    cy={7}
                    r={3.5}
                    fill='none'
                    stroke='var(--avatar-ring, hsl(var(--muted-foreground)))'
                    strokeWidth={1}
                  />
                )}
              </svg>
            )}
          </span>
        </Measured>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · ui/Avatar’s markup (the real one needs the signed-in app’s providers)'
      dashboardPreview={
        <Measured>
          <Today
            {...PEOPLE[0]}
            size={s.size === 'sm' ? 'sm' : s.size === 'lg' ? 'lg' : 'md'}
            rounded={s.shape === SHAPES[0]}
            picture={s.image}
            {...(presence ? { presence } : {})}
          />
        </Measured>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Avatar props'>
            <SelectControl
              label='size'
              value={s.size}
              options={SIZES}
              onChange={v => set('size', v)}
              hint={`${SIZE_PX[s.size]}px; today’s side shows its nearest size`}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='size-12'
            />
          </ControlGroup>
          <ControlGroup title='Parts'>
            <ToggleControl
              label='AvatarImage (loaded)'
              checked={s.image}
              onChange={v => set('image', v)}
            />
            <TextControl
              label='AvatarFallback'
              value={s.initials}
              onChange={v => set('initials', v)}
            />
          </ControlGroup>
          <ControlGroup title='Open, not decided'>
            <SelectControl
              label='shape'
              value={s.shape}
              options={SHAPES}
              onChange={v => set('shape', v)}
            />
            <SelectControl
              label='fallback fill'
              value={s.fill}
              options={FILLS}
              onChange={v => set('fill', v)}
            />
            <SelectControl
              label='badge / presence'
              value={s.badge}
              options={BADGES}
              onChange={v => set('badge', v)}
            />
            <ToggleControl
              label='1px inner ring (stock)'
              checked={s.ring}
              onChange={v => set('ring', v)}
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'parts',
          label: 'Sizes and parts',
          content: (
            <div className='flex flex-col gap-6' data-inspect-root>
              {SIZES.map(size => (
                <div key={size} className='flex items-center gap-4'>
                  <span className='w-16 font-mono text-[11px] text-muted-foreground'>
                    {size} · {SIZE_PX[size]}
                  </span>
                  <Avatar size={size}>
                    <AvatarFallback>P</AvatarFallback>
                  </Avatar>
                  <Avatar size={size}>
                    <AvatarImage src={PICTURE} alt='Priya' />
                    <AvatarFallback>P</AvatarFallback>
                  </Avatar>
                  <Avatar size={size}>
                    <AvatarFallback>P</AvatarFallback>
                    <AvatarBadge />
                  </Avatar>
                  <AvatarGroup>
                    {PEOPLE.slice(0, 3).map(p => (
                      <Avatar key={p.id} size={size}>
                        <AvatarFallback>{p.name[0]}</AvatarFallback>
                      </Avatar>
                    ))}
                    <AvatarGroupCount>+2</AvatarGroupCount>
                  </AvatarGroup>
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
              description='The plan’s six looks over today’s ~200 sites. Today’s column copies ui/Avatar’s markup, sizes, palette hash and presence mask; the planned column is the stock Avatar with the className a wrapper would pass to keep today’s look, except where a row says it shows stock.'
            >
              <LooksTable looks={LOOKS} plannedLabel='Stock @xyne/ui Avatar, today’s look kept' />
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
