import type { ReactElement, ReactNode } from 'react';
import { Button as UiButton } from '@xyne/ui/components/button';
import { Loader2Icon, MicIcon, PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { BUTTON_TOKENS } from '../playgrounds/buttonTokens';
import type { BehaviourChange, ComponentStory, DecisionRef, Knob, StoryGroup } from './types';

/**
 * Button story, current with HEAD e20d869448. "Before" draws the dashboard Button as it was on main
 * (`ui/Button`, a cva of Tailwind classes, copied below), plus the exact classes of the hand-built
 * buttons that moved onto it. "Now" is the real @xyne/ui Button with the size names, variants and
 * classNames the sites use at HEAD; ui/Button passes the package size names straight through.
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
// Decisions (all ruled; the dates are the rulings, the commits are where they landed)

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
  'Ruled 20 Dec: corners, padding, hover and press are the package values. Ruled 23 Dec: ui/Button takes the package size names as they are and every site sits on a package size (btn4, btn5).',
);
const D_INVERTED = D(
  'D-inverted',
  'Ruled 20 Dec: inverted becomes secondary, with today’s colours added as className at each site.',
);
const D_GREEN = D(
  'D-green',
  'Ruled 20 Dec: green action becomes default (coral), green link becomes link.',
);
const D_MEDIA = D(
  'D-media',
  'Ruled 20 Dec: on-media buttons become outline plus className at the site so they look like today.',
);
const D_COLOURS = D(
  'D-colours',
  'Ruled 20 Dec: hardcoded colours map to a plain package variant by meaning: red destructive, filled action (blue, green, desk, amber confirm) default, quiet ghost, grey secondary.',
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
const D_CURSOR = D(
  'D-disabled-cursor',
  'Accepted 21 Dec: disabled buttons use the package default cursor; the ones with a tooltip keep not-allowed.',
);
const D_CALL = D(
  'D-call',
  'Done in b9dce91606 once the test-call ruling was in: the call controls keep their dark colours as className on a ghost Button.',
);
const D_DARK_ICON = D(
  'btn6',
  'Ruled 23 Dec (A): icon-only ghost buttons that used to be muted take the stock dark icon colour.',
);
const D_AMBER = D('btn3', 'Ruled 23 Dec (A): amber buttons become the plain grey secondary.');
const D_PADDING = D(
  'btn7',
  'Ruled 23 Dec (A): stock package padding (10px, 8px on the icon side) is accepted.',
);
const D_SNAP = D(
  'btn8',
  'Ruled 23 Dec (A): a height between two package sizes snaps to the nearest one per group, ties toward 32.',
);
const D_GROW = D(
  'btn9',
  'Ruled 27 Dec (A): buttons that grow with their text keep growing, from a package-size minimum.',
);
const D_SQUARE = D(
  'btn10',
  'Ruled 27 Dec (A): the ten 30 and 34px squares become icon (32); the Projects expand button follows its 28px star neighbour (icon-sm).',
);
const D_ODD = D(
  'btn11',
  'Ruled 27 Dec (A): snap the odd sizes to the ladder; the four big tiles keep their own size.',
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
  'Same height as before (the old default, 36px, is now lg), new corners (6px to 8px) and tighter side padding (16px to 10px), so text buttons read a little narrower.';

/** One variant at the chosen text size: before on the old default size, now on the package. */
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

/** A label long enough to wrap in a 256px column, so the grow-with-text buttons grow. */
const GROW_TEXT = 'When the ticket moves to Review, require the In Review sign-off form';

// ---------------------------------------------------------------------------------------------
// Groups

const GROUPS: readonly StoryGroup[] = [
  // ---- Variants ----
  variantGroup('default', {
    sites: '419 (150 explicit, 269 implicit)',
    where: [
      'Call/CallControls/RecordingStopDialog.tsx:88',
      'xyne-desk/DeskSettings/InlineSignatureEditor.tsx:133',
      'xyne-desk/DeskSettings/TestClassificationForm.tsx:80',
    ],
    kind: 'look',
    what: 'Still the coral fill. The hover now dims to 80% (was 90%), corners are 8px (were 6px) and the side padding is 10px (was 16px). The old default size is lg here, so the height is the same 36px.',
    why: 'The package is the single source of a look, so the wrapper no longer restates one. Hover, corners and padding are the stock values.',
    decision: D_SINGLE_SOURCE,
  }),
  variantGroup('destructive', {
    sites: 124,
    where: [
      'AIScreen/SidebarProjects/ProjectDialogs.tsx:84',
      'Automation/AutomationsList/AutomationsList.tsx:423',
      'Board/BoardStageConfigScreen/BoardStageConfigScreen.tsx:3018',
    ],
    kind: 'look',
    what: 'The solid red fill with white text became the soft red tint with red text (10% fill, 20% on hover).',
    why: 'Ruled 20 Dec: one destructive look, the package one, at every size. Trade-off the page records: confirm dialogs lose their solid red, and the tint is dim in Midnight. The ten delete and purge confirms use the browser’s own box instead (ov9).',
    decision: D_DESTRUCTIVE,
  }),
  variantGroup('outline', {
    sites: 737,
    where: [
      'AIScreen/AISidebar.tsx:670',
      'AIOnboarding/AIOnboardingOverlay.tsx:49',
      'AIScreen/ReactArtifact/ArtifactErrorOverlay.tsx:196',
    ],
    kind: 'look',
    what: 'Same bordered look. The hover fill uses muted instead of accent, and the corners and padding follow the package.',
    why: SIZE_WHAT,
    decision: D_SIZING,
  }),
  variantGroup('secondary', {
    sites: 221,
    where: [
      'AIScreen/AIChatThread.tsx:1146',
      'AIScreen/Workspace/design/DesignShareButton.tsx:216',
      'Automation/AutomationBuilder/TriggerCard/TriggerCard.tsx:299',
    ],
    kind: 'look',
    what: 'Same grey fill. The hover now mixes 5% of the foreground into the fill instead of dimming it to 80%.',
    why: 'Stock package hover, part of the single-source ruling.',
    decision: D_SINGLE_SOURCE,
  }),
  variantGroup('ghost', {
    sites: '1,479',
    where: [
      'AIScreen/AISidebar.tsx:652',
      'Call/CallControls/RecordingStopDialog.tsx:77',
      'routes/ProjectsScreen/ProjectsScreen.tsx:87',
    ],
    kind: 'look',
    what: 'Same quiet button; the hover fill is muted (was accent) and icon-only ones use the stock dark icon (were muted grey).',
    why: 'Stock package look; every icon button agrees. Ruled 23 Dec (btn6): accept the dark icon.',
    decision: D_DARK_ICON,
  }),
  variantGroup('link', {
    sites: 60,
    where: [
      'ui/UserProfile/UserProfile.tsx:478',
      'Board/CustomField/CustomField.tsx:523',
      'Call/CallNotesPanel/CallNotesPanel.tsx:98',
    ],
    kind: 'look',
    what: 'Same coral text link with an underline on hover; size and padding follow the package. Most links use size inline.',
    why: SIZE_WHAT,
    decision: D_SIZING,
  }),

  // ---- Sizes ----
  {
    id: 'sizes-text',
    name: 'Text sizes',
    category: 'Sizes',
    sites: '1,690 (xs 84, sm 148, default 705, lg 708, xl 45)',
    where: ['ui/Button/Button.tsx passes the package sizes through'],
    mapping:
      "size='xs' (24) | 'sm' (28) | 'default' (32) | 'lg' (36) | 'xl' (40); main's sm, default, lg are now default, lg, xl",
    knobs: [VARIANT_KNOB],
    kind: 'look',
    what: 'ui/Button takes the package size names as they are, with no old-name map. Main’s three text sizes keep their height under a new name: sm 32 is default, default 36 is lg, lg 40 is xl; xs 24 and sm 28 are new steps. With no size a button is the package default, 32px (4 sites, all intended).',
    why: 'Ruled 23 Dec (btn4, btn5): every button takes a package size and no site sets its own height.',
    decision: D_SIZING,
    before: (
      <Row>
        <OldButton variant='outline' size='sm'>
          Small 32
        </OldButton>
        <OldButton variant='outline'>Default 36</OldButton>
        <OldButton variant='outline' size='lg'>
          Large 40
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
    sites: '1,049 (icon-xs 360, icon-sm 336, icon 268, icon-lg 51, icon-xl 34)',
    where: ['ui/Button/Button.tsx passes the package sizes through'],
    mapping:
      "size='icon-xs' (24) | 'icon-sm' (28) | 'icon' (32) | 'icon-lg' (36) | 'icon-xl' (40); main's iconSm, icon, iconLg are now icon, icon-lg, icon-xl",
    knobs: [VARIANT_KNOB],
    kind: 'look',
    what: 'The five package squares, 24 to 40px. Main’s iconSm 32 is icon, icon 36 is icon-lg, iconLg 40 is icon-xl. An icon-only button needs an aria-label or a title.',
    why: 'Same rulings. A site that used a text size with a size-N square now takes the icon size of that square (btn8, btn10).',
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
    sites: 339,
    where: [
      'AIScreen/AboutAgentPanel.tsx:216',
      'AIScreen/ReactArtifact/ArtifactAppPane.tsx:120',
      'ui/UserProfile/UserProfile.tsx:478',
    ],
    mapping: "size='inline'",
    kind: 'look',
    what: 'Still no height, but the package inline also drops all padding, keeps a 6px icon gap and takes the text size and weight of its context. Sites that need spacing keep it in their className.',
    why: 'inline is a package size, so the wrapper no longer defines its own.',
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
  {
    id: 'sizes-padding',
    name: 'Stock padding',
    category: 'Sizes',
    sites: '186 centred buttons (every text button gets it)',
    where: ['Every text button; see the variant groups'],
    mapping: 'package padding: px-2.5, pl-2 or pr-2 beside an icon; xl px-4',
    kind: 'look',
    what: 'Text buttons are about 12px narrower: 10px each side where it was 16 (12 with an icon, now 8 on the icon side). The height is the same, so a right-aligned button’s text moves 3 to 7px right and a centred one’s edges each move in about 6px.',
    why: 'Ruled 23 Dec (btn7): accept the stock padding. Buttons that had lost a left alignment were put back.',
    decision: D_PADDING,
    before: (
      <div className='flex w-64 flex-col items-end gap-2 rounded-lg border border-dashed border-border p-2'>
        <OldButton variant='outline'>Cancel</OldButton>
        <OldButton>
          <PlusIcon />
          Create
        </OldButton>
      </div>
    ),
    now: (
      <div className='flex w-64 flex-col items-end gap-2 rounded-lg border border-dashed border-border p-2'>
        {ui('outline', 'lg', 'Cancel')}
        {ui(
          'default',
          'lg',
          <>
            <PlusIcon data-icon='inline-start' />
            Create
          </>,
        )}
      </div>
    ),
  },
  {
    id: 'sizes-snap',
    name: 'In-between heights snapped',
    category: 'Sizes',
    sites: '184 sites changed',
    where: [
      'AIScreen/AISidebar.tsx:445',
      'Chat/SlashCommandArtifactBanner.tsx:207',
      'Canvas/CanvasCommentsPanel/CanvasCommentsPanel.tsx:507',
      'Canvas/CanvasPanel/CanvasPanel.tsx:398',
    ],
    mapping:
      "size-[20px] -> 'icon-xs' | size-[26px] -> 'icon-sm' | h-[20px or 26px] -> 'xs' | h-[30px] -> 'default'",
    kind: 'look',
    what: 'Heights that sat between two package sizes took the nearest one. 20px and 16px icons are icon-xs (24), 26px icons icon-sm (28), 20 and 26px text buttons xs (24), 30 and 34px text buttons default (32). Each picture pair differs by at most 4px.',
    why: 'Ruled 23 Dec (btn8): nearest per group, ties toward 32, so no site sets its own height.',
    decision: D_SNAP,
    before: (
      <Row>
        <OldButton variant='outline' size='icon' label='Close' className='size-5'>
          <PlusIcon className='size-3' />
        </OldButton>
        <OldButton variant='outline' size='icon' label='Close' className='size-[26px]'>
          <PlusIcon className='size-3.5' />
        </OldButton>
        <OldButton variant='outline' size='sm' className='h-[26px] px-2.5 text-xs'>
          Open
        </OldButton>
        <OldButton variant='outline' size='sm' className='h-[30px]'>
          Reply
        </OldButton>
      </Row>
    ),
    now: (
      <Row>
        {ui('outline', 'icon-xs', <PlusIcon />, undefined, 'Close')}
        {ui('outline', 'icon-sm', <PlusIcon />, undefined, 'Close')}
        {ui('outline', 'xs', 'Open')}
        {ui('outline', 'default', 'Reply')}
      </Row>
    ),
  },
  {
    id: 'sizes-square',
    name: 'Square icons at 30 and 34',
    category: 'Sizes',
    sites: 10,
    where: [
      'Tickets/TicketsHeader/TicketsHeader.tsx:135',
      'Tickets/TicketsHeader/CustomiseViewPopover.tsx:196',
      'Tickets/TicketsHeader/ShareViewPopover.tsx:207',
      'routes/ProjectsScreen/ProjectsScreen.tsx:87 (icon-sm)',
      'routes/SdlcScreen/SdlcFileList.tsx:895, :1172 and the Discussions Toggle',
      'Chat/MessageAttachment/MessageAttachment.tsx:489',
    ],
    mapping: "size='icon' (32); the Projects expand-sidebar button is size='icon-sm' (28)",
    kind: 'look',
    what: 'Squares that were 30px or 34px are icon, 32px (2px bigger or smaller). The Projects expand-sidebar button is icon-sm (28) because the star beside it is 28. The whole SDLC files toolbar row is 32: the paste group wrapper is h-8 and the Discussions Toggle is the package Toggle icon.',
    why: 'Ruled 27 Dec (btn10): all ten toward 32, unless the neighbour says otherwise.',
    decision: D_SQUARE,
    before: (
      <Row>
        <OldButton variant='outline' size='icon' label='Search' className='size-[30px]'>
          <PlusIcon />
        </OldButton>
        <OldButton variant='outline' size='icon' label='Download' className='size-[34px]'>
          <PlusIcon />
        </OldButton>
      </Row>
    ),
    now: (
      <Row>
        {ui('outline', 'icon', <PlusIcon />, undefined, 'Search')}
        {ui('outline', 'icon', <PlusIcon />, undefined, 'Download')}
      </Row>
    ),
  },
  {
    id: 'sizes-odd',
    name: 'Odd sizes snapped, four tiles kept',
    category: 'Sizes',
    sites: '22 snapped, 4 kept',
    where: [
      'Canvas/CanvasList/CanvasList.tsx:2319 (xs)',
      'Chat/TwinReplyDraft/ThreadAssistDock.tsx:843, :860 (icon-sm)',
      'BarCustomize/BarRemoveButton.tsx:31 and hooks/useChannelAssignGate.tsx:42 (icon-xs)',
      'kept: Chat/DirectMessages/DmsPage.tsx:426, Settings/VoiceSignatureModal/VoiceSignatureModal.tsx:343, Board/BoardStageConfigScreen/BoardStageConfigScreen.tsx:2904, routes/RecordingDetailV2Screen/components/SummaryTemplateTestPanel.tsx:266',
    ],
    mapping:
      "h-6 inline -> 'xs' | 24x28 -> 'icon-sm' | size-5 -> 'icon-xs'; the four tiles keep size-14, h-[120px] and h-20",
    kind: 'look',
    what: 'The last hand-set sizes took the ladder: 24px text buttons are xs (identical), 26x32 icons icon-sm, 20px badges (sidebar remove, toast close, Organise dismiss, stage and priority pickers) icon-xs. Four stay as they are: two 56px round buttons and two big tiles.',
    why: 'Ruled 27 Dec (btn11): snap groups 1, 2 and 4, leave the tiles. The two 20px strays found afterwards (remove badge, toast close) were snapped the same way.',
    decision: D_ODD,
    before: (
      <Row>
        <OldButton variant='outline' size='inline' className='h-6 px-2 text-xs'>
          Scope
        </OldButton>
        <OldButton variant='outline' size='icon' label='Remove' className='size-5 rounded-full'>
          <PlusIcon className='size-2.5' />
        </OldButton>
        <OldButton variant='outline' size='icon' label='Reply' className='h-[26px] w-8'>
          <PlusIcon />
        </OldButton>
      </Row>
    ),
    now: (
      <Row>
        {ui('outline', 'xs', 'Scope')}
        {ui('outline', 'icon-xs', <PlusIcon />, 'rounded-full', 'Remove')}
        {ui('outline', 'icon-sm', <PlusIcon />, undefined, 'Reply')}
      </Row>
    ),
  },
  {
    id: 'sizes-back',
    name: 'Back buttons',
    category: 'Sizes',
    sites: 7,
    where: [
      'routes/AIScreen/library/agents/detail/AgentDetailHeaderV2.tsx:128',
      'routes/AIScreen/library/developers/detail/DeveloperToolDetailV2.tsx:52',
      'routes/AIScreen/library/mcp/detail/ClawMcpDetailV2.tsx:202',
      'routes/AIScreen/library/shared/primitives/BrowseDialog.tsx:166',
    ],
    mapping: "size='sm' className='pl-0 pr-2 gap-0 ...' (was inline + h-7)",
    kind: 'none',
    what: 'Nothing visible: a h-7 inline button is size sm (28px) with pl-0, so the arrow stays where it was.',
    why: 'Part of btn11. sm brings px-2.5, so the left padding is cancelled at the site.',
    decision: D_ODD,
    before: (
      <OldButton
        variant='ghost'
        size='inline'
        className='h-7 items-center gap-0 pr-2 text-muted-foreground'
      >
        <PlusIcon />
        Back to agents
      </OldButton>
    ),
    now: ui(
      'ghost',
      'sm',
      <>
        <PlusIcon />
        Back to agents
      </>,
      'items-center gap-0 pl-0 pr-2 text-muted-foreground',
    ),
  },
  {
    id: 'sizes-grow',
    name: 'Grow with their text',
    category: 'Sizes',
    sites: 3,
    where: [
      'Automation/AutomationBuilder/StepCard/TemplateAttachmentsField.tsx:261',
      'Board/BoardStageConfigScreen/BoardStageConfigScreen.tsx:374',
      'Tickets/TicketsHeader/ShareViewPopover.tsx:267',
    ],
    mapping: "size='xl' | 'xl' | 'lg' with className='h-auto min-h-10 | min-h-10 | min-h-9'",
    kind: 'look',
    what: 'They still grow with wrapped text, but from a package size: Create a file tile 80 to 40 (still 80 beside the Upload tile), condition row 40 to 40, person row 38 to 36.',
    why: 'Ruled 27 Dec (btn9, A): keep growing, start from a package size. Pictures: btn9-*-A.',
    decision: D_GROW,
    before: (
      <div className='flex w-64 flex-col gap-2'>
        <OldButton
          variant='ghost'
          className='h-auto min-h-[40px] w-full justify-start whitespace-normal rounded-xl border border-border bg-background px-2 py-2 text-left'
        >
          {GROW_TEXT}
        </OldButton>
        <OldButton
          variant='ghost'
          size='sm'
          className='h-auto min-h-[38px] justify-start whitespace-normal text-left'
        >
          Ada Lovelace, ada@example.com
        </OldButton>
      </div>
    ),
    now: (
      <div className='flex w-64 flex-col gap-2'>
        {ui(
          'ghost',
          'xl',
          GROW_TEXT,
          'h-auto min-h-10 w-full justify-start whitespace-normal rounded-xl border border-border bg-background px-2 py-2 text-left',
        )}
        {ui(
          'ghost',
          'lg',
          'Ada Lovelace, ada@example.com',
          'h-auto min-h-9 justify-start whitespace-normal text-left',
        )}
      </div>
    ),
  },

  // ---- Looks that moved onto a variant ----
  {
    id: 'look-inverted',
    name: 'Inverted',
    category: 'Looks that moved',
    sites: '52 carry bg-foreground text-background (40 on secondary, 12 on another variant)',
    where: [
      'AIScreen/AIChatThread.tsx:1146',
      'Chat/XyneCalendarSidebar/CallDetailSidebarView.tsx:660',
      'AIScreen/Workspace/design/DesignShareButton.tsx:216',
      'Canvas/CanvasListGrouped/CanvasListGrouped.tsx:652',
    ],
    mapping: "variant='secondary' className='bg-foreground text-background hover:bg-foreground/90'",
    kind: 'look',
    what: 'A secondary Button with today’s dark colours as className at each site: same heights (28 small Send, 36 Join), a few px narrower from stock padding.',
    why: 'Ruled 20 Dec. Fifteen of the original sites were hardcoded black and now flip to light on Midnight, like the rest of the dark buttons.',
    decision: D_INVERTED,
    before: (
      <div className='flex w-72 flex-col gap-3'>
        <button
          type='button'
          className={cn(
            RAW,
            'self-start rounded-full bg-foreground px-3 py-1.5 text-xs font-medium text-background hover:opacity-90',
          )}
        >
          Send
        </button>
        <OldButton className='w-full rounded-lg font-semibold bg-foreground text-background hover:bg-foreground/90'>
          Join call
        </OldButton>
      </div>
    ),
    now: (
      <div className='flex w-72 flex-col gap-3'>
        {ui(
          'secondary',
          'sm',
          'Send',
          'self-start rounded-full text-xs bg-foreground text-background hover:bg-foreground/90',
        )}
        {ui(
          'secondary',
          'lg',
          'Join call',
          'w-full rounded-lg font-semibold bg-foreground text-background hover:bg-foreground/90',
        )}
      </div>
    ),
  },
  {
    id: 'look-green-action',
    name: 'Green action',
    category: 'Looks that moved',
    sites: '23 moved (7 shared, 16 hand-built); none keeps the green',
    where: [
      'Chat/AddDmForm/AddDmForm.tsx:164',
      'Chat/AddSectionForm/AddSectionForm.tsx:136',
      'Chat/ChatDirectory/ManageSectionChannelsDialog.tsx:208',
    ],
    mapping: "variant='default'",
    kind: 'look',
    what: 'Green confirm buttons are now the coral default, the same height (36px as lg).',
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
    sites: '12 moved (1 shared, 11 hand-built)',
    where: [
      'ui/UserProfile/UserProfile.tsx:478, :692, :823',
      'Call/CallNotesPanel/CallNotesPanel.tsx:98',
    ],
    mapping: "variant='link' size='inline'",
    kind: 'look',
    what: 'Green text links are now the coral link variant.',
    why: 'Ruled 20 Dec together with the green action.',
    decision: D_GREEN,
    before: (
      <button
        type='button'
        className='flex items-center gap-1 text-sm text-action-primary transition-opacity hover:opacity-80'
      >
        + Add Team Name
      </button>
    ),
    now: ui('link', 'inline', '+ Add Team Name', 'text-sm gap-1 transition-opacity'),
  },
  {
    id: 'look-desk',
    name: 'Desk accent',
    category: 'Looks that moved',
    sites: '13 moved',
    where: [
      'xyne-desk/DeskSettings/InlineSignatureEditor.tsx:133',
      'xyne-desk/DeskSettings/TestClassificationForm.tsx:80',
      'xyne-desk/DeskReport/DeskReportPanel.tsx:248',
    ],
    mapping: "variant='default'",
    kind: 'look',
    what: 'The indigo desk button is now the plain coral default Button, with no desk colour kept: 32px (default) where it was 32, 36px (lg) where it was 36.',
    why: 'The hardcoded-colours rule (20 Dec) maps desk, blue and green fills to default by meaning; the earlier idea of a desk-coloured secondary is not what shipped.',
    decision: D_COLOURS,
    before: (
      <button
        type='button'
        className={cn(
          RAW,
          'rounded-[10px] bg-desk-accent px-[12px] py-[6px] text-white hover:bg-desk-accent-hover',
        )}
      >
        Apply
      </button>
    ),
    now: ui('default', 'default', 'Apply'),
  },
  {
    id: 'look-amber',
    name: 'Amber chip',
    category: 'Looks that moved',
    sites: 5,
    where: ['Automation/AutomationBuilder/TriggerCard/TriggerCard.tsx:299'],
    mapping: "variant='secondary'",
    kind: 'look',
    what: 'The amber tint with amber text (the “Choose a trigger” chip) is the neutral grey secondary with dark text. Amber confirm buttons elsewhere are the coral default, quiet amber text is ghost.',
    why: 'Ruled 23 Dec (btn3): accept secondary, no warning look of its own.',
    decision: D_AMBER,
    before: (
      <button
        type='button'
        className={cn(
          RAW,
          'rounded-md bg-amber-500/10 px-3 py-1.5 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400',
        )}
      >
        Choose a trigger
      </button>
    ),
    now: ui('secondary', 'default', 'Choose a trigger'),
  },
  {
    id: 'look-media',
    name: 'On media (overlay)',
    category: 'Looks that moved',
    sites: '5 carry the on-media classes (icon-xl 4, icon-sm 1)',
    where: [
      'Call/PresentationMode/PresentationModeOverlay.tsx:204, :223',
      'Call/ScreenShareFullscreenModal/ScreenShareFullscreenModal.tsx:165',
      'ui/files/AttachmentPreview.tsx:484',
    ],
    mapping:
      "variant='outline' size='icon-xl' className='rounded-full border-white/20 bg-black/50 text-white/90 hover:bg-black/70 hover:text-white'",
    stage: 'center',
    kind: 'look',
    what: 'Round translucent buttons over images are outline Buttons that keep today’s dark colours as a className; the 40px size is unchanged, only the corners and focus ring follow the package.',
    why: 'Ruled 20 Dec.',
    decision: D_MEDIA,
    before: (
      <div className='rounded-lg bg-[linear-gradient(135deg,#5d6f7e,#2a3540_60%,#141a20)] p-4'>
        <button
          type='button'
          aria-label='Close'
          className='inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white/90 hover:bg-black/70 hover:text-white'
        >
          <PlayIcon className='size-4' />
        </button>
      </div>
    ),
    now: (
      <div className='rounded-lg bg-[linear-gradient(135deg,#5d6f7e,#2a3540_60%,#141a20)] p-4'>
        {ui(
          'outline',
          'icon-xl',
          <PlayIcon />,
          'rounded-full border-white/20 bg-black/50 text-white/90 hover:bg-black/70 hover:text-white dark:border-white/20 dark:bg-black/50 dark:hover:bg-black/70',
          'Close',
        )}
      </div>
    ),
  },
  {
    id: 'look-pill',
    name: 'Pill',
    category: 'Looks that moved',
    sites:
      '185 carry rounded-full (ghost 84, outline 47, secondary 20, default 11, destructive 7, the rest set by a condition)',
    where: [
      'Activity/ActivityCalendarWeekView.tsx:178',
      'Chat/XyneCalendarSidebar/XyneCalendarSidebar.tsx:397',
      'xyne-desk/DraftCard/DraftCard.tsx:528',
    ],
    mapping: "any variant + className='rounded-full'",
    kind: 'look',
    what: 'A pill keeps its matching variant and adds rounded-full at the site; main’s sm 32 is now default 32, so the height is the same.',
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
    sites: '4 carry #333537 (8 with any hex fill)',
    where: [
      'Call/CallViews/MiniCallView.tsx:122',
      'Call/CallViews/FullCallView.tsx:751',
      'Call/CallControls/CallControls.tsx:577',
      'Call/CallPrivacyIndicator/CallPrivacyIndicator.tsx:124',
    ],
    mapping:
      "variant='ghost' size='icon' | 'xl' className='rounded-full bg-[#333537] text-[#e3e3e3] hover:bg-[#404245] ...'",
    kind: 'look',
    what: 'The dark round call buttons are ghost Buttons that keep their dark colours as a className, so they stay dark in every theme. The 32px round button is icon (32); the 40px minimize pill is xl, which has 16px side padding where it had 12, so it is 8px wider.',
    why: 'Moved in b9dce91606 with the other call and recording buttons, after the test-call ruling.',
    decision: D_CALL,
    before: (
      <Row>
        <button
          type='button'
          aria-label='Mute'
          className='inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#333537] text-[#e3e3e3] transition-colors hover:bg-[#404245]'
        >
          <MicIcon className='size-4' />
        </button>
        <button
          type='button'
          className='flex h-10 items-center gap-2 rounded-full bg-[#333537] px-3 text-sm font-medium text-[#e3e3e3] hover:bg-[#404245]'
        >
          <MicIcon className='size-4' />
          Minimize
        </button>
      </Row>
    ),
    now: (
      <Row>
        {ui(
          'ghost',
          'icon',
          <MicIcon />,
          'rounded-full bg-[#333537] text-[#e3e3e3] hover:bg-[#404245] hover:text-[#e3e3e3] dark:hover:bg-[#404245]',
          'Mute',
        )}
        {ui(
          'ghost',
          'xl',
          <>
            <MicIcon />
            Minimize
          </>,
          'flex items-center gap-2 rounded-full bg-[#333537] text-[#e3e3e3] hover:bg-[#404245] hover:text-[#e3e3e3] dark:hover:bg-[#404245]',
        )}
      </Row>
    ),
  },
  {
    id: 'look-hardcoded',
    name: 'Hardcoded colours',
    category: 'Looks that moved',
    sites: '53 shared Button sites (plus 18 blue and 5 coral hand-built)',
    where: [
      'Board/BoardCreateScreen/BoardCreateScreen.tsx:186',
      'Board/BoardStageConfigScreen/BoardStageConfigScreen.tsx:393 (ghost)',
      'Form/FormBuilder/FormBuilder.tsx:606 (ghost)',
    ],
    mapping: 'plain variant by meaning: default / secondary / ghost / destructive',
    kind: 'look',
    what: 'Hex blues, greens and ambers on primary actions became the plain coral default (36px lg where it was 36); quiet ones became ghost or secondary; amber confirms follow the same rule.',
    why: 'Ruled 20 Dec: each hardcoded colour maps to a plain package variant by meaning, nothing added.',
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
        {ui('default', 'default', 'Join')}
      </Row>
    ),
  },
  {
    id: 'look-row-delete',
    name: 'Row delete and trash icons',
    category: 'Looks that moved',
    sites: '65 moved (157 icon-only delete or remove ghost buttons now)',
    where: [
      'Apps/EditAppForm/EditAppForm.tsx:101',
      'AnalyticsDashboard/QueryResults.tsx:513',
      'AnalyticsDashboard/QueryDashboardScreen.tsx:785',
    ],
    mapping: "variant='ghost' size='icon-xs' | 'icon-sm' | 'icon' | 'icon-lg' by the old height",
    kind: 'look',
    what: 'Grey icon buttons that turned red on hover are plain ghost icons with no red. They keep their old height on the ladder (28 shown here: icon-sm).',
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
    now: ui('ghost', 'icon-sm', <Trash2Icon />, undefined, 'Delete'),
  },
  {
    id: 'look-sent-image',
    name: 'Sent-image overlay actions',
    category: 'Looks that moved',
    sites: 11,
    where: [
      'Chat/MessageAttachment/MessageAttachment.tsx:489 (Copy Image)',
      'Chat/MessageAttachment/DownloadButton.tsx:77',
      'Chat/MessageAttachment/DeleteButton.tsx:76',
    ],
    mapping:
      "variant='outline' size='icon' className='border-transparent bg-transparent shadow-none ...'",
    kind: 'look',
    what: 'A bare dark icon on the transparent overlay with 18px icons and a muted hover fill. It is 32px (icon), 2px smaller than the 34px it was; the three overlay buttons stay equal.',
    why: 'They sit on an image, so they follow the on-media ruling with HEAD’s look kept at the site (21 Dec); the 34 to 32 is btn10.',
    decision: D_SQUARE,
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
        size='icon'
        aria-label='Download'
        className='border-transparent bg-transparent text-foreground shadow-none hover:bg-muted dark:border-transparent dark:bg-transparent dark:hover:bg-muted'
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
    sites: '181 pass loading, 8 pass trackAction',
    where: [
      'AIScreen/AISidebar.tsx:680',
      'AIScreen/SidebarProjects/ProjectDialogs.tsx:84',
      'AppSidebar/UpdateStatusModal.tsx:547',
    ],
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
    sites: '58 write cursor-not-allowed (44 also set pointer-events-auto, so it shows)',
    where: [
      'AIScreen/Workspace/LocalDiffView.tsx:115',
      'AIScreen/Workspace/design/DesignShareButton.tsx:35',
      'AppNavigator/AppNavigator.tsx:71',
    ],
    mapping: 'package: disabled:pointer-events-none; tooltip sites add disabled:cursor-not-allowed',
    kind: 'look',
    what: 'Disabled buttons used to show a not-allowed cursor; now they show the default cursor, except the ones that carry a tooltip.',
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
    why: 'Stock package classes, accepted with the single-source ruling.',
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
    id: 'sizes',
    title: 'Size names',
    before:
      'ui/Button had its own names (sm 32, default 36, lg 40, icon 36, iconSm 32, iconLg 40) and mapped them onto the package’s.',
    now: 'ui/Button passes the package names straight through (xs 24, sm 28, default 32, lg 36, xl 40, the icon squares, inline). Every Button takes one; a button with no size is the package default, 32px.',
    why: 'Ruled 23 Dec (btn4): no old-name map, so a name means the same thing in the dashboard and the package. Committed in e20d869448.',
    decision: D_SIZING,
  },
  {
    id: 'analytics',
    title: 'PostHog attributes (trackId and trackProps)',
    before: 'trackId and trackProps became data-ph-capture-attribute-* attributes on the button.',
    now: 'Unchanged: the wrapper builds the same attributes and passes them to the package Button. The wrapper’s tests (Button.test.tsx) cover them.',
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
    now: 'The package’s render prop does it, with nativeButton off, and the spinner and children are left to the child.',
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
    now: 'The package sets pointer-events-none, so the default cursor shows; the 44 sites with a tooltip turn pointer events back on and keep not-allowed.',
    why: 'Accepted 21 Dec as the stock behaviour.',
    decision: D_CURSOR,
  },
  {
    id: 'expanded',
    title: 'Open fill only for popup triggers',
    before: 'No open-state fill on buttons.',
    now: 'The outline, ghost and secondary variants keep their fill only while an aria-haspopup button is expanded.',
    why: 'Stock package behaviour (620673eb71).',
  },
  {
    id: 'press',
    title: 'Press-down',
    before: 'No press feedback.',
    now: 'The button moves down 1px while pressed, except on popup triggers.',
    why: 'Stock package behaviour, part of the single-source ruling.',
    decision: D_SINGLE_SOURCE,
  },
];

// ---------------------------------------------------------------------------------------------

export const BUTTON_STORY: ComponentStory = {
  id: 'button',
  status: 'migrated',
  summary:
    'The dashboard Button draws the @xyne/ui Button and passes its size names straight through: all 3,101 Buttons take a package size (xs 24 to xl 40, the icon squares, inline), in-between heights snapped, 30 and 34px squares are icon 32, grow-with-text buttons start from a package minimum, padding is stock. Solid red destructive is a soft tint, and the one-off looks sit on the six variants.',
  artifact: 'https://claude.ai/artifact/7AmmdntkYz7ngSTfjgy2Ez',
  migration: {
    from: 'The old ui/Button: its own variants and sizes, built from Tailwind classes',
    wrapper: '@/components/ui/Button (logic only: loading, trackAction, the accessible-name rule)',
    to: '@xyne/ui/components/button',
    removed: ['the old size names (sm 32, default 36, lg 40, iconSm, icon, iconLg) and their map'],
    note: 'Sites keep importing ui/Button; it now draws the package Button and passes the package size names straight through.',
  },
  groups: GROUPS,
  behaviour: BEHAVIOUR,
  tokens: BUTTON_TOKENS,
};
