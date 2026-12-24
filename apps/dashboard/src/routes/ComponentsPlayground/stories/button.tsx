import type { ReactElement, ReactNode } from 'react';
import { Button as UiButton } from '@xyne/ui/components/button';
import { Loader2Icon, MicIcon, PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { BUTTON_TOKENS } from '../playgrounds/buttonTokens';
import type { Decision } from '../playgrounds/shell';
import type { BehaviourChange, ComponentStory, DecisionRef, Knob, StoryGroup } from './types';

/**
 * Button story. "Before" draws the dashboard Button as it was on main (`ui/Button`, a cva of Tailwind
 * classes, copied below), plus the exact classes of the hand-built buttons that moved onto it. "Now" is
 * the real @xyne/ui Button; ui/Button passes the package size names straight through.
 */

// ---------------------------------------------------------------------------------------------
// Before: the dashboard Button on main

type OldVariant = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
type OldSize = 'default' | 'sm' | 'lg' | 'icon' | 'iconSm' | 'iconLg' | 'inline';

const OLD_BASE =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*="size-"])]:size-4 shrink-0 [&_svg]:shrink-0 outline-hidden focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] cursor-pointer disabled:cursor-not-allowed';

const OLD_VARIANT: Record<OldVariant, string> = {
  default: 'bg-primary text-primary-foreground hover:bg-primary/90',
  destructive:
    'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60',
  outline:
    'border bg-background text-foreground hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50',
  secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
  ghost: 'text-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
  link: 'text-primary underline-offset-4 hover:underline',
};

const OLD_SIZE: Record<OldSize, string> = {
  default: 'h-9 px-4 py-2 has-[>svg]:px-3',
  sm: 'h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5',
  lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
  icon: 'size-9',
  iconSm: 'size-8',
  iconLg: 'size-10',
  inline: 'h-auto justify-start',
};

const OldButton = ({
  variant = 'default',
  size = 'default',
  className,
  disabled,
  children,
  label,
}: {
  variant?: OldVariant;
  size?: OldSize;
  className?: string;
  disabled?: boolean;
  children?: ReactNode;
  label?: string;
}): ReactElement => (
  <button
    type='button'
    disabled={disabled}
    aria-label={label}
    className={cn(OLD_BASE, OLD_VARIANT[variant], OLD_SIZE[size], className)}
  >
    {children}
  </button>
);

/** A hand-built `<button>` as the sites wrote it: the bare classes and nothing else. */
const RAW = 'inline-flex items-center justify-center gap-2 text-sm font-medium whitespace-nowrap';

// ---------------------------------------------------------------------------------------------
// Now: the package Button, with the package's own size names

type UiVariant = OldVariant;
type UiSize =
  | 'xs'
  | 'sm'
  | 'default'
  | 'lg'
  | 'xl'
  | 'icon-xs'
  | 'icon-sm'
  | 'icon'
  | 'icon-lg'
  | 'icon-xl'
  | 'inline';

const VARIANTS: readonly OldVariant[] = [
  'default',
  'destructive',
  'outline',
  'secondary',
  'ghost',
  'link',
];
const TEXT_SIZES = ['xs', 'sm', 'default', 'lg', 'xl'] as const;
const ICON_SIZES = ['icon-xs', 'icon-sm', 'icon', 'icon-lg', 'icon-xl'] as const;

const asVariant = (v: string | undefined): OldVariant => VARIANTS.find(x => x === v) ?? 'default';
const asTextSize = (v: string | undefined): UiSize => TEXT_SIZES.find(x => x === v) ?? 'lg';

/** A side-by-side-friendly row: same content on both sides so an overlay diff lines up. */
const Row = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-wrap items-center gap-3'>{children}</div>
);

const ui = (
  variant: UiVariant,
  size: UiSize,
  children: ReactNode,
  className?: string,
  label?: string,
): ReactElement => (
  <UiButton variant={variant} size={size} className={className} aria-label={label}>
    {children}
  </UiButton>
);

// ---------------------------------------------------------------------------------------------
// Decisions

const D = (id: string, note: string, state: DecisionRef['state'] = 'ruled'): DecisionRef => ({
  id,
  note,
  state,
});

const D_DESTRUCTIVE = D(
  'D-destructive',
  'Ruled 20 Dec: every destructive look becomes the package soft red tint.',
);
const D_SINGLE_SOURCE = D(
  'D-single-source',
  'Ruled 20 Dec: @xyne/ui is the single source of a look; the dashboard wrapper keeps logic only.',
);
const D_SIZING = D(
  'D-sizing',
  'Ruled 20 Dec: corners, padding, hover and press are the package values; old size names map to the package size of the same height.',
);
const D_INVERTED = D(
  'D-inverted',
  'Ruled 20 Dec: inverted becomes secondary, with today’s colours added as className at each site.',
);
const D_GREEN = D(
  'D-green',
  'Ruled 20 Dec: green action becomes default (coral), green link becomes link.',
);
const D_DESK = D(
  'D-desk',
  'Ruled 20 Dec: desk accent becomes secondary; the user reviews shots after migration, like inverted.',
);
const D_MEDIA = D(
  'D-media',
  'Ruled 20 Dec: on-media buttons become outline plus className at the site so they look like today.',
);
const D_COLOURS = D(
  'D-colours',
  'Ruled 20 Dec: hardcoded colours map to a plain package variant by meaning (action, quiet, destructive).',
);
const D_PILL = D(
  'D-pill',
  'Ruled 20 Dec: a pill keeps its matching variant plus rounded-full at the site.',
);
const D_LOADING = D('D-loading', 'Ruled 20 Dec: loading stays in the dashboard wrapper.');
const D_ROW_DELETE = D(
  'D-row-delete',
  'Ruled 21 Dec: icon-only row delete and trash buttons become plain ghost, no red.',
);
const D_LIGHT = D(
  'D-light-surface',
  'Ruled 21 Dec: a ghost button on a surface that stays light in Midnight takes HEAD’s text colour at the site.',
);
const D_CURSOR = D(
  'D-disabled-cursor',
  'Accepted 21 Dec: disabled buttons use the package default cursor; the 45 with a tooltip keep not-allowed.',
);
const O6 = D(
  'O6',
  'Open: muted icon-only ghost buttons now use the stock dark icon colour.',
  'open',
);

// ---------------------------------------------------------------------------------------------
// Knobs

const VARIANT_KNOB: Knob = {
  id: 'variant',
  label: 'variant',
  options: VARIANTS,
  default: 'default',
};
const SIZE_KNOB: Knob = {
  id: 'size',
  label: 'size',
  options: TEXT_SIZES,
  default: 'lg',
};

const SIZE_WHAT =
  'Same height as before, new corners (6px to 8px) and tighter side padding (16px to 10px), so text buttons read a little narrower.';

/** One variant at the chosen text size: before on the old classes, now on the package. */
const variantGroup = (
  variant: OldVariant,
  fields: Pick<StoryGroup, 'sites' | 'what' | 'why' | 'kind' | 'where'> &
    Partial<Pick<StoryGroup, 'decision'>>,
): StoryGroup => ({
  id: `variant-${variant}`,
  name: variant[0]?.toUpperCase() + variant.slice(1),
  category: 'Variants',
  mapping: `variant='${variant}'`,
  knobs: [SIZE_KNOB],
  before: (
    <Row>
      <OldButton variant={variant}>Save</OldButton>
      <OldButton variant={variant}>
        <PlusIcon />
        Add
      </OldButton>
    </Row>
  ),
  now: (k): ReactElement => {
    const size = asTextSize(k['size']);
    return (
      <Row>
        {ui(variant, size, 'Save')}
        {ui(
          variant,
          size,
          <>
            <PlusIcon data-icon='inline-start' />
            Add
          </>,
        )}
      </Row>
    );
  },
  ...fields,
});

// ---------------------------------------------------------------------------------------------
// Groups

const GROUPS: readonly StoryGroup[] = [
  // ---- Variants ----
  variantGroup('default', {
    sites: '428 (154 explicit, 274 implicit)',
    where: ['Dialog confirms across the app'],
    kind: 'look',
    what: 'Still the coral fill. The hover now dims to 80% (was 90%), corners are 8px (were 6px) and the side padding is 10px (was 16px).',
    why: 'The package is the single source of a look, so the wrapper no longer restates one. Hover, corners and padding are the stock values.',
    decision: D_SINGLE_SOURCE,
  }),
  variantGroup('destructive', {
    sites: 132,
    where: ['Delete confirm dialogs: Automations, Jira migration, Tickets, Desk email, Secrets'],
    kind: 'look',
    what: 'The solid red fill with white text became the soft red tint with red text (10% fill, 20% on hover).',
    why: 'Ruled 20 Dec: one destructive look, the package one, at every size. Trade-off the page records: confirm dialogs lose their solid red, and the tint is dim in Midnight.',
    decision: D_DESTRUCTIVE,
  }),
  variantGroup('outline', {
    sites: 'not counted separately',
    kind: 'look',
    what: 'Same bordered look. The hover fill uses muted instead of accent, and the corners and padding follow the package.',
    why: SIZE_WHAT,
    decision: D_SIZING,
  }),
  variantGroup('secondary', {
    sites: 'not counted separately',
    kind: 'look',
    what: 'Same grey fill. The hover now mixes 5% of the foreground into the fill instead of dimming it to 80%.',
    why: 'Stock package hover. Nothing in the notes records a separate reason for this one.',
    decision: D_SINGLE_SOURCE,
  }),
  variantGroup('ghost', {
    sites: '1,512 (all ghost buttons)',
    kind: 'look',
    what: 'Same quiet button; the hover fill is muted (was accent) and icon-only ghost buttons that were muted now use the stock dark icon colour.',
    why: 'Stock package look; every icon button agrees. Whether to keep the dark icon is still open.',
    decision: O6,
  }),
  variantGroup('link', {
    sites: 'not counted separately',
    kind: 'look',
    what: 'Same coral text link with an underline on hover; size and padding follow the package.',
    why: SIZE_WHAT,
    decision: D_SIZING,
  }),

  // ---- Sizes ----
  {
    id: 'sizes-text',
    name: 'Text sizes',
    category: 'Sizes',
    sites: 'all text buttons',
    where: ['ui/Button/Button.tsx passes the package sizes through'],
    mapping: "size='xs' (24) | 'sm' (28) | 'default' (32) | 'lg' (36) | 'xl' (40)",
    knobs: [VARIANT_KNOB],
    kind: 'look',
    what: 'ui/Button takes the package size names as they are. Every site sets the size of the height it rendered on main; with no size a button is the package default, 32px.',
    why: 'Ruled 23 Dec: no old-name map. Padding, text size, gap and corner overrides at the sites are the next pass.',
    decision: D_SIZING,
    before: (
      <Row>
        <OldButton variant='outline' size='sm'>
          Small
        </OldButton>
        <OldButton variant='outline'>Default</OldButton>
        <OldButton variant='outline' size='lg'>
          Large
        </OldButton>
      </Row>
    ),
    now: (k): ReactElement => {
      const v = asVariant(k['variant']);
      return (
        <Row>
          {TEXT_SIZES.map(s => (
            <UiButton key={s} variant={v} size={s}>
              {s}
            </UiButton>
          ))}
        </Row>
      );
    },
  },
  {
    id: 'sizes-icon',
    name: 'Icon sizes',
    category: 'Sizes',
    sites: 'all icon-only buttons',
    where: ['ui/Button/Button.tsx passes the package sizes through'],
    mapping: "size='icon-xs' (24) | 'icon-sm' (28) | 'icon' (32) | 'icon-lg' (36) | 'icon-xl' (40)",
    knobs: [VARIANT_KNOB],
    kind: 'look',
    what: 'The five package squares, 24 to 40px. An icon-only button needs an aria-label or a title.',
    why: 'Same ruling. A site that used a text size with a size-N square now takes the icon size of that square.',
    decision: D_SIZING,
    before: (
      <Row>
        <OldButton variant='outline' size='iconSm' label='Add'>
          <PlusIcon />
        </OldButton>
        <OldButton variant='outline' size='icon' label='Add'>
          <PlusIcon />
        </OldButton>
        <OldButton variant='outline' size='iconLg' label='Add'>
          <PlusIcon />
        </OldButton>
      </Row>
    ),
    now: (k): ReactElement => {
      const v = asVariant(k['variant']);
      return (
        <Row>
          {ICON_SIZES.map(s => (
            <UiButton key={s} variant={v} size={s} aria-label='Add'>
              <PlusIcon />
            </UiButton>
          ))}
        </Row>
      );
    },
  },
  {
    id: 'sizes-inline',
    name: 'Inline',
    category: 'Sizes',
    sites: 'not counted separately',
    where: ['Small inline text buttons that carry their own height and padding'],
    mapping: "size='inline'",
    kind: 'look',
    what: 'Still no height or padding, but it now takes the text size and weight of its context and drops side padding.',
    why: 'inline is a package size, so the wrapper no longer defines its own. Sites that need spacing keep it in their className.',
    decision: D_SINGLE_SOURCE,
    before: (
      <p className='text-xs'>
        Need help?{' '}
        <OldButton variant='link' size='inline'>
          Contact support
        </OldButton>
      </p>
    ),
    now: (
      <p className='text-xs'>
        Need help?{' '}
        <UiButton variant='link' size='inline'>
          Contact support
        </UiButton>
      </p>
    ),
  },

  // ---- Looks that moved onto a variant ----
  {
    id: 'look-inverted',
    name: 'Inverted',
    category: 'Looks that moved',
    sites: '77 (24 on the shared Button, 12 applied now, 12 wait on the call ruling)',
    where: [
      'Call details, whiteboard, Tickets header, Jira migration, recording controls, chat Send',
    ],
    mapping: "variant='secondary' className='bg-foreground text-background hover:bg-foreground/90'",
    kind: 'look',
    what: 'The dark button is now a secondary Button with today’s colours as a className at each site.',
    why: 'Ruled 20 Dec. The user reviews full-page shots after migration. 15 of the 77 were hardcoded black and now flip to light on Midnight.',
    decision: D_INVERTED,
    before: (
      <Row>
        <OldButton className='bg-foreground text-background hover:bg-foreground/90'>
          Create
        </OldButton>
        <button type='button' className={cn(RAW, 'h-9 rounded-lg bg-black px-4 text-white')}>
          Sign in
        </button>
      </Row>
    ),
    now: (
      <Row>
        {ui('secondary', 'lg', 'Create', 'bg-foreground text-background hover:bg-foreground/90')}
        {ui('secondary', 'lg', 'Sign in', 'bg-foreground text-background hover:bg-foreground/90')}
      </Row>
    ),
  },
  {
    id: 'look-green-action',
    name: 'Green action',
    category: 'Looks that moved',
    sites: '23 (7 shared, 16 hand-built)',
    where: [
      'Xyne AI settings',
      'Calendar call popup',
      'Create channel / DM / section',
      'Report an issue',
    ],
    mapping: "variant='default'",
    kind: 'look',
    what: 'Green confirm buttons are now the coral default.',
    why: 'Decided 9 Dec and kept on 20 Dec: confirms look the same in every dialog.',
    decision: D_GREEN,
    before: (
      <OldButton className='bg-action-primary text-action-primary-foreground hover:bg-action-primary/90'>
        Confirm
      </OldButton>
    ),
    now: ui('default', 'lg', 'Confirm'),
  },
  {
    id: 'look-green-link',
    name: 'Green link',
    category: 'Looks that moved',
    sites: '12 (1 shared, 11 hand-built)',
    where: ['Profile', 'Report an issue', 'Recordings', 'Quick reactions'],
    mapping: "variant='link'",
    kind: 'look',
    what: 'Green text links are now the coral link variant.',
    why: 'Ruled 20 Dec together with the green action.',
    decision: D_GREEN,
    before: (
      <button type='button' className='text-sm font-medium text-action-primary hover:underline'>
        Details
      </button>
    ),
    now: ui('link', 'lg', 'Details'),
  },
  {
    id: 'look-desk',
    name: 'Desk accent',
    category: 'Looks that moved',
    sites: '13 hand-built',
    where: ['Desk metrics', 'Reports', 'AI classification', 'Desk settings', 'Telephony'],
    mapping: "variant='secondary'",
    kind: 'undecided',
    what: 'The indigo desk button is now a secondary Button. Drawn here with the desk colour kept as a className, the way inverted was handled.',
    why: 'Ruled 20 Dec to use secondary and review shots afterwards. The notes do not say whether the desk colour stays as a className, so this drawing follows the inverted rule and is not confirmed.',
    decision: D_DESK,
    before: (
      <button
        type='button'
        className={cn(RAW, 'h-9 rounded-[10px] bg-desk-accent px-4 text-white')}
      >
        Apply
      </button>
    ),
    now: ui('secondary', 'lg', 'Apply', 'bg-desk-accent text-white hover:bg-desk-accent/90'),
  },
  {
    id: 'look-media',
    name: 'On media (overlay)',
    category: 'Looks that moved',
    sites: '24 hand-built, 7 recipes',
    where: ['Call fullscreen exits', 'Attachment play buttons', 'File viewer arrows'],
    mapping:
      "variant='outline' className='rounded-full border-white/20 bg-black/50 text-white hover:bg-black/70'",
    stage: 'center',
    kind: 'look',
    what: 'Round translucent buttons over images are outline Buttons that keep today’s dark colours as a className; only the corners and focus ring follow the package.',
    why: 'Ruled 20 Dec. The screen-share exit button also changed look with the swap; accepting that is still open.',
    decision: D_MEDIA,
    before: (
      <div className='rounded-lg bg-[linear-gradient(135deg,#5d6f7e,#2a3540_60%,#141a20)] p-4'>
        <button
          type='button'
          aria-label='Play'
          className='inline-flex size-9 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white'
        >
          <PlayIcon className='size-4' />
        </button>
      </div>
    ),
    now: (
      <div className='rounded-lg bg-[linear-gradient(135deg,#5d6f7e,#2a3540_60%,#141a20)] p-4'>
        {ui(
          'outline',
          'icon-lg',
          <PlayIcon />,
          'rounded-full border-white/20 bg-black/50 text-white hover:bg-black/70 hover:text-white',
          'Play',
        )}
      </div>
    ),
  },
  {
    id: 'look-pill',
    name: 'Pill',
    category: 'Looks that moved',
    sites: '302 (23 shared, 279 hand-built)',
    where: ['Round icon buttons (call controls, avatars, FABs)', 'Capsules with text'],
    mapping: "any variant + className='rounded-full'",
    kind: 'look',
    what: 'A pill keeps its matching variant and adds rounded-full at the site.',
    why: 'Ruled 20 Dec.',
    decision: D_PILL,
    before: (
      <OldButton variant='outline' size='sm' className='rounded-full'>
        Filter
      </OldButton>
    ),
    now: ui('outline', 'default', 'Filter', 'rounded-full'),
  },
  {
    id: 'look-call',
    name: 'Call controls (grey)',
    category: 'Looks that moved',
    sites: '8 hand-built',
    where: ['Call controls', 'Full and mini call views', 'Participants pill'],
    mapping: "variant='secondary' size='icon-xl' className='rounded-full bg-[#333537] text-white'",
    kind: 'undecided',
    what: 'The dark round call buttons would be secondary icon-xl Buttons with their dark colours as a className, so they stay dark in every theme.',
    why: 'The notes say the call and recording rows wait on the test-call ruling, so this is the plan, not a shipped change.',
    decision: D('O-call', 'Open: the call-control mapping waits on the test-call ruling.', 'open'),
    before: (
      <button
        type='button'
        aria-label='Mute'
        className='inline-flex size-10 items-center justify-center rounded-full bg-[#333537] text-white'
      >
        <MicIcon className='size-5' />
      </button>
    ),
    now: (
      <UiButton
        variant='secondary'
        size='icon-xl'
        aria-label='Mute'
        className='rounded-full bg-[#333537] text-white hover:bg-[#333537]/90'
      >
        <MicIcon />
      </UiButton>
    ),
  },
  {
    id: 'look-hardcoded',
    name: 'Hardcoded colours',
    category: 'Looks that moved',
    sites: '53 shared Button sites (plus 18 blue and 5 coral hand-built)',
    where: [
      'Board create, edit and stage screens',
      'Form builder',
      'Channel settings',
      'File viewer',
    ],
    mapping: 'plain variant by meaning: default / secondary / ghost / destructive',
    kind: 'look',
    what: 'Hex blues, greens and ambers on primary actions became the plain coral default; quiet ones became ghost or secondary. Amber confirms became secondary.',
    why: 'Ruled 20 Dec: each hardcoded colour maps to a plain package variant by meaning, nothing added. Amber going to secondary is still open.',
    decision: D_COLOURS,
    before: (
      <Row>
        <OldButton className='bg-[#6276BE] text-white hover:bg-[#6276BE]/90'>Save</OldButton>
        <button type='button' className={cn(RAW, 'h-8 rounded-lg bg-amber-500 px-3 text-white')}>
          Join
        </button>
      </Row>
    ),
    now: (
      <Row>
        {ui('default', 'lg', 'Save')}
        {ui('secondary', 'default', 'Join')}
      </Row>
    ),
  },
  {
    id: 'look-row-delete',
    name: 'Row delete and trash icons',
    category: 'Looks that moved',
    sites: 65,
    where: ['Row-delete buttons in lists and settings rows'],
    mapping: "variant='ghost' size='icon'",
    kind: 'look',
    what: 'Grey icon buttons that turned red on hover are plain ghost icons with no red.',
    why: 'Ruled 21 Dec. Labelled buttons and dialog confirms stay destructive.',
    decision: D_ROW_DELETE,
    before: (
      <button
        type='button'
        aria-label='Delete'
        className='rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive'
      >
        <Trash2Icon className='size-4' />
      </button>
    ),
    now: ui('ghost', 'icon', <Trash2Icon />, undefined, 'Delete'),
  },
  {
    id: 'look-light-surface',
    name: 'Ghost on a light surface',
    category: 'Looks that moved',
    sites: 2,
    where: ['/dashboards rail: card Delete, header Create dashboard'],
    mapping: "variant='ghost' className='text-xyne-gray-500 hover:bg-xyne-gray-50 ...'",
    kind: 'none',
    what: 'Nothing visible: both keep their HEAD text colour as a className.',
    why: 'The rail stays a light panel in Midnight, so the stock ghost foreground vanished on it (1.24:1). Ruled 21 Dec; any ghost button on a surface that stays light gets the same fix.',
    decision: D_LIGHT,
    before: (
      <div className='rounded-lg bg-white p-3'>
        <OldButton variant='ghost' size='sm' className='text-xyne-gray-600 hover:bg-xyne-gray-100'>
          Create dashboard
        </OldButton>
      </div>
    ),
    now: (
      <div className='rounded-lg bg-white p-3'>
        {ui('ghost', 'default', 'Create dashboard', 'text-xyne-gray-600 hover:bg-xyne-gray-100')}
      </div>
    ),
  },
  {
    id: 'look-sent-image',
    name: 'Sent-image overlay actions',
    category: 'Looks that moved',
    sites: 11,
    where: ['Copy Image', 'Download x5', 'Delete x5'],
    mapping:
      "variant='outline' className='size-[34px] border-transparent bg-transparent shadow-none ...'",
    kind: 'none',
    what: 'Nothing visible: a bare dark icon on the transparent overlay, 34px, 18px icons, hover fill muted.',
    why: 'They sit on an image, so they follow the on-media ruling with HEAD’s look kept at the site. Ruled 21 Dec.',
    decision: D_MEDIA,
    before: (
      <button
        type='button'
        aria-label='Download'
        className='inline-flex size-[34px] items-center justify-center rounded-md text-foreground hover:bg-muted'
      >
        <PlayIcon className='size-[18px]' />
      </button>
    ),
    now: (
      <UiButton
        variant='outline'
        aria-label='Download'
        className='size-[34px] border-transparent bg-transparent text-foreground shadow-none hover:bg-muted dark:border-transparent dark:bg-transparent dark:hover:bg-muted'
      >
        <PlayIcon className='size-[18px]' />
      </UiButton>
    ),
  },

  // ---- States ----
  {
    id: 'state-loading',
    name: 'Loading',
    category: 'States',
    sites: 168,
    where: ['Save and submit buttons that pass loading or pending'],
    mapping: 'wrapper: loading shows a spinner and disables the button',
    kind: 'logic',
    what: 'Nothing visible: the spinner and the disabled fade look the same, only on the new package look.',
    why: 'Loading stays in the dashboard wrapper (ruled 20 Dec) because it is Xyne logic, not a look.',
    decision: D_LOADING,
    before: (
      <OldButton disabled>
        <Loader2Icon className='size-4 animate-spin' />
        Saving
      </OldButton>
    ),
    now: (
      <UiButton size='lg' disabled>
        <Loader2Icon className='size-4 animate-spin' />
        Saving
      </UiButton>
    ),
  },
  {
    id: 'state-disabled',
    name: 'Disabled cursor',
    category: 'States',
    sites: 'about 34 lose not-allowed; 45 with a tooltip keep it',
    where: ['Share a public link', 'Canvas filter "Capped at 6"', '"Coming soon" nav item'],
    mapping: 'package: disabled:pointer-events-none; tooltip sites add disabled:cursor-not-allowed',
    kind: 'look',
    what: 'Disabled buttons used to show a not-allowed cursor; now they show the default cursor.',
    why: 'Accepted 21 Dec: the stock package behaviour. A disabled button that carries a tooltip keeps not-allowed at the site so the tooltip still opens.',
    decision: D_CURSOR,
    before: <OldButton disabled>Share</OldButton>,
    now: (
      <UiButton size='lg' disabled>
        Share
      </UiButton>
    ),
  },
  {
    id: 'state-aria',
    name: 'Press, invalid and open states',
    category: 'States',
    sites: 'every button',
    where: ['Package states: aria-invalid, aria-expanded on popup triggers, active press'],
    mapping: 'package base classes',
    kind: 'look',
    what: 'New in the package: the button presses down 1px, an invalid button gets the red border and ring, and a menu trigger keeps its fill while its menu is open (not for plain aria-expanded).',
    why: 'These are stock package classes. The notes record no separate ruling.',
    decision: D_SINGLE_SOURCE,
    before: <OldButton variant='outline'>Menu</OldButton>,
    now: (
      <UiButton variant='outline' size='lg' aria-invalid>
        Menu
      </UiButton>
    ),
  },
];

// ---------------------------------------------------------------------------------------------
// Behaviour

const BEHAVIOUR: readonly BehaviourChange[] = [
  {
    id: 'analytics',
    title: 'PostHog attributes (trackId and trackProps)',
    before: 'trackId and trackProps became data-ph-capture-attribute-* attributes on the button.',
    now: 'Unchanged: the wrapper builds the same attributes and passes them to the package Button. 20 tests cover the wrapper.',
    why: 'Logic stays in the dashboard wrapper (ruled 20 Dec). No analytics change was intended.',
    decision: D_SINGLE_SOURCE,
  },
  {
    id: 'track-action',
    title: 'trackAction pending spinner',
    before:
      'Click ran onClick, then the action with a spinner and the button disabled until it settled; thrown errors were swallowed.',
    now: 'Unchanged.',
    why: 'Same wrapper logic, kept as is.',
  },
  {
    id: 'as-child',
    title: 'asChild',
    before: 'Radix Slot made the single child the button.',
    now: 'The package ’s render prop does it, with nativeButton off, and the spinner and children are left to the child.',
    why: 'The package Button is built on Base UI, which has render instead of asChild. The wrapper keeps the old API so callers did not change.',
  },
  {
    id: 'submit',
    title: 'Default type',
    before: 'A button with no type submitted its form (the browser default).',
    now: 'The wrapper still passes type submit when none is given.',
    why: 'Base UI would make it type button, which would break existing forms.',
  },
  {
    id: 'disabled-cursor',
    title: 'Disabled buttons ignore the pointer',
    before: 'Disabled buttons showed a not-allowed cursor.',
    now: 'The package sets pointer-events-none, so the default cursor shows; 45 tooltip sites turn pointer events back on.',
    why: 'Accepted 21 Dec as the stock behaviour.',
    decision: D_CURSOR,
  },
  {
    id: 'expanded',
    title: 'Open fill only for popup triggers',
    before: 'No open-state fill on buttons.',
    now: 'The outline, ghost and secondary variants keep their fill only while an aria-haspopup button is expanded.',
    why: 'Stock package behaviour; the playground notes it as the package rule (620673eb71).',
  },
  {
    id: 'press',
    title: 'Press-down',
    before: 'No press feedback.',
    now: 'The button moves down 1px while pressed, except on popup triggers.',
    why: 'Stock package behaviour. No separate ruling recorded.',
  },
];

// ---------------------------------------------------------------------------------------------
// Open decisions, drawn

const DECISIONS: readonly Decision[] = [
  {
    title: 'O3. Amber buttons became secondary',
    detail: '5 buttons. Recommended: accept; warning stays on the icon or text, not the button.',
    options: [
      {
        label: 'Secondary (applied now)',
        preview: <UiButton variant='secondary'>Dismiss</UiButton>,
      },
      {
        label: 'A warning look of its own',
        preview: (
          <button type='button' className={cn(RAW, 'h-8 rounded-lg bg-amber-500 px-3 text-white')}>
            Dismiss
          </button>
        ),
        note: 'Would need a new variant or a className at each site.',
      },
    ],
  },
  {
    title: 'O8. Recording stop dialog: Skip is almost invisible on dark',
    detail:
      '2 buttons, on the overlays page. Recommended: Save stays coral, Skip takes the secondary look.',
    options: [
      {
        label: 'Ghost with grey text (applied now)',
        preview: <UiButton variant='ghost'>Skip</UiButton>,
      },
      { label: 'Secondary', preview: <UiButton variant='secondary'>Skip</UiButton> },
    ],
  },
];

// ---------------------------------------------------------------------------------------------

export const BUTTON_STORY: ComponentStory = {
  id: 'button',
  status: 'migrated',
  summary:
    'The dashboard Button now draws the @xyne/ui Button: package corners, padding, hover and press; solid red destructive became the soft tint; many one-off looks moved onto the six variants.',
  artifact: 'https://claude.ai/artifact/7AmmdntkYz7ngSTfjgy2Ez',
  groups: GROUPS,
  behaviour: BEHAVIOUR,
  decisions: DECISIONS,
  tokens: BUTTON_TOKENS,
};
