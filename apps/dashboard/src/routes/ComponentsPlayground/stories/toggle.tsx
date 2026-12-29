import type { ReactElement, ReactNode } from 'react';
import { Toggle } from '@xyne/ui/components/toggle';
import {
  Bold,
  Bookmark,
  Check,
  Database,
  Heading,
  Info,
  MessageCircle,
  MessageSquare,
  PanelRight,
  Pin,
  Type,
  Video,
  WrapText,
} from 'lucide-react';
import { cn } from '@/utils/classNames';
import { TOGGLE_TOKENS } from '../playgrounds/TogglePlayground';
import { GROUPS } from '../playgrounds/togglePressedColour';
import type { Site, ToggleSize } from '../playgrounds/togglePressedColour';
import type { ComponentStory, DecisionRef, KnobValues, StoryGroup } from './types';

/**
 * Toggle story, current to HEAD a1fb4079d3. "Before" draws the exact classes main builds (hand-rolled
 * `<button aria-pressed>` and Buttons with per-site pressed classes; main has no shared Toggle).
 * "Now" is the real @xyne/ui Toggle with the variant, size and className each site passes at HEAD.
 * File:line values are the `<Toggle` tags (`git show HEAD:<file>`).
 */

const ARTIFACT = 'https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN';

const D_NEUTRAL: DecisionRef = {
  id: 'pressed-neutral',
  note: 'Every pressed state takes the neutral grey fill with ink text, in both variants. Ruled 21 Dec ("only the package\'s current variants"); the user kept the applied migration for all 8 pressed-colour groups on 23 Dec.',
  state: 'ruled',
};
const D_T5: DecisionRef = {
  id: 'T5',
  note: 'Muted text at rest, stock hover fill with ink, stock 3px ring, stock 150ms motion. Ruled 21 Dec.',
  state: 'ruled',
};
const D_T3: DecisionRef = {
  id: 'T3',
  note: 'The Toggle uses the package Button size set. Ruled 21 Dec; the Button size pass (e20d869448) snapped the in-between heights.',
  state: 'ruled',
};
const D_BTN10: DecisionRef = {
  id: 'btn10',
  note: 'Square 30 and 34 icon buttons are the 32 `icon` size. Ruled with the Button size pass, 23 Dec.',
  state: 'ruled',
};
const D_T1: DecisionRef = {
  id: 'T1',
  note: "Panel openers become Toggles and keep aria-pressed. Changed on the user's go, 21 Dec.",
  state: 'ruled',
};

const BTN = 'inline-flex shrink-0 items-center justify-center cursor-default';

const Mark = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='text-[10px] text-muted-foreground'>{children}</span>
);

const Pair = ({
  label,
  idle,
  on,
}: {
  label: string;
  idle: ReactNode;
  on: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <span className='text-[11px] text-foreground'>{label}</span>
    <div className='flex items-center gap-4'>
      <div className='flex flex-col items-center gap-1'>
        {idle}
        <Mark>idle</Mark>
      </div>
      <div className='flex flex-col items-center gap-1'>
        {on}
        <Mark>pressed</Mark>
      </div>
    </div>
  </div>
);

const Stack = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-col gap-4'>{children}</div>
);

// ---------------------------------------------------------------------------------------------
// Drawing a site: its exact old classes, and the Toggle with the props it passes at HEAD

const oldDraw = (sites: readonly Site[]): ReactElement => (
  <Stack>
    {sites.map(s => (
      <Pair
        key={s.file}
        label={s.label}
        idle={
          <span className={cn(s.base)}>
            {s.icon}
            {s.text}
          </span>
        }
        on={
          <span className={cn(s.base, s.on)}>
            {s.icon}
            {s.text}
          </span>
        }
      />
    ))}
  </Stack>
);

const newDraw = (sites: readonly Site[], override?: KnobValues): ReactElement => (
  <Stack>
    {sites.map(s => {
      const size = (override?.['size'] as ToggleSize | undefined) ?? s.size;
      return (
        <Pair
          key={s.file}
          label={s.label}
          idle={
            <Toggle
              variant={s.variant}
              size={size}
              className={s.className}
              aria-label={`${s.label} idle`}
            >
              {s.icon}
              {s.text}
            </Toggle>
          }
          on={
            <Toggle
              variant={s.variant}
              size={size}
              className={s.className}
              pressed
              aria-label={`${s.label} pressed`}
            >
              {s.icon}
              {s.text}
            </Toggle>
          }
        />
      );
    })}
  </Stack>
);

// ---------------------------------------------------------------------------------------------
// Group 1 to 8: the pressed colour changes

interface GroupMeta {
  name: string;
  sites: number;
  what: string;
  why: string;
}

const META: Record<string, GroupMeta> = {
  g1: {
    name: 'G1 · Editor toolbars: coral icon on grey',
    sites: 35,
    what: 'The grey pressed fill was already there; the pressed icon goes from coral to ink. Buttons use package icon sizes (28px, 24px in the email toolbar) instead of padding, and take the stock hover fill. The email Align buttons gained aria-pressed. Insert image is now a ghost Button with aria-expanded (its open state replaces pressed). Shown: a composer button and an email button; composer 11, compact toolbar 3, mobile 10, email 11.',
    why: 'Neutral pressed fill ruled 21 Dec; the user kept all 8 groups as migrated on 23 Dec. Insert image is a popup opener, not a toggle (Q6).',
  },
  g2: {
    name: 'G2 · Solid coral fill',
    sites: 4,
    what: 'Search Compare, Canvas Diff ×2 and Annotate: pressed was solid coral with white text; now the grey fill. Canvas Diff also loses its grey fill at rest. Compare is now an outline toggle at 28px (was 26px) and has aria-pressed; Diff is the default 32px size.',
    why: 'Neutral pressed fill ruled 21 Dec; the strong coral state was one of the arbitrary looks the user kept as migrated on 23 Dec.',
  },
  g3: {
    name: 'G3 · Coral icon, no fill',
    sites: 2,
    what: 'Streams focus and pin: pressed was only a coral icon. It is now the grey fill with an ink icon, in a 28px button (was 26px).',
    why: 'Neutral pressed fill ruled 21 Dec. The plan had weighed a special "text colour only" tone; it was not added.',
  },
  g4: {
    name: 'G4 · Coral tint with coral border',
    sites: 1,
    what: 'App Publish: pressed was a coral tint with a 30% coral border. Now an outline toggle: grey fill, the border stays neutral. Same 28px size.',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
  g5: {
    name: 'G5 · Blue tint with blue border',
    sites: 1,
    what: 'Dashboard Chat: pressed was a 10% blue tint with a blue border and dark text. Now an outline toggle at the default 32px size with the grey fill. Upstream main deleted the dynamic dashboard (#4161), so this site goes when the branch is rebased: the totals then read 65 tags, 67 sites and 45 coloured sites.',
    why: 'Neutral pressed fill ruled 21 Dec. The old ink did not flip in Midnight (dark on dark).',
  },
  g6: {
    name: 'G6 · Action-colour outline',
    sites: 1,
    what: 'Error-report Mic: pressed was an action-colour border and text (green in Classic, blue in Midnight), no fill. Now an outline toggle with the grey fill; aria-pressed is new. 28px tall (was 26px).',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
  g7: {
    name: 'G7 · Indigo tint',
    sites: 1,
    what: 'Ticket exact-search "ab" chip: pressed was an indigo tint with indigo text. Now the grey fill, in the 24px xs size (was 18px).',
    why: 'Neutral pressed fill ruled 21 Dec; xs from the Button size set (T3).',
  },
  g8: {
    name: 'G8 · Red tint',
    sites: 1,
    what: 'Voice "problems only" (dev-only panel): pressed was a red tint with red text. Now the grey fill, in the 24px xs size (was 20px). aria-pressed is new.',
    why: 'Neutral pressed fill ruled 21 Dec.',
  },
};

/** G1 draws one composer and one email button; every other group draws all of its sites. */
const shown = (id: string, sites: readonly Site[]): readonly Site[] =>
  id === 'g1' ? [sites[0]!, sites[24]!] : sites;

const g1Where = (sites: readonly Site[]): string[] =>
  [0, 11, 14, 24].map(i => sites[i]!.file).concat([sites[13]!.file + ' (Insert image)']);

const pressedGroups: readonly StoryGroup[] = GROUPS.map(g => {
  const m = META[g.id];
  if (!m) throw new Error(`No story text for ${g.id}`);
  if (g.sites.length !== m.sites) throw new Error(`${g.id} lists ${g.sites.length} sites`);
  const first = g.sites[0]!;
  const draw = shown(g.id, g.sites);
  return {
    id: g.id,
    name: m.name,
    category: 'Pressed colour',
    sites: m.sites,
    where: g.id === 'g1' ? g1Where(g.sites) : Array.from(new Set(g.sites.map(s => s.file))),
    before: oldDraw(draw),
    now: newDraw(draw),
    kind: 'look' as const,
    what: m.what,
    why: m.why,
    decision: D_NEUTRAL,
    mapping:
      g.id === 'g1'
        ? "variant='default' size='icon-sm' (email: size='icon-xs'); Insert image: <Button variant='ghost' size='icon-sm' aria-expanded>"
        : `variant='${first.variant}' size='${first.size}'${first.className ? ` className='${first.className}'` : ''}`,
  };
});

// ---------------------------------------------------------------------------------------------
// The other Toggle sites: pressed was already grey, or had no fill

const site = (
  label: string,
  file: string,
  base: string,
  on: string,
  icon: ReactNode,
  variant: Site['variant'],
  size: ToggleSize,
  extra: Partial<Site> = {},
): Site => ({
  label,
  file,
  screen: '',
  before: '',
  base,
  on,
  icon,
  variant,
  size,
  ...extra,
});

const IC = 'size-4';

const GREY_SAME: readonly Site[] = [
  site(
    'File preview Wrap / Pages',
    'components/FilePreview/chrome.tsx:97',
    `${BTN} size-7 rounded-md text-muted-foreground`,
    'bg-muted text-foreground',
    <WrapText className={IC} />,
    'default',
    'icon-sm',
    { className: 'shrink-0' },
  ),
  site(
    'Chat composer "Toggle formatting toolbar"',
    'components/ui/InputBox/InputBox.tsx:2203',
    `${BTN} rounded p-1.5 text-muted-foreground`,
    'bg-accent text-foreground',
    <Type className={IC} />,
    'default',
    'icon-sm',
  ),
  site(
    'Chat composer discussion title',
    'components/Chat/ChatInput/ChatInput.tsx:1425',
    `${BTN} rounded p-1.5 text-muted-foreground`,
    'bg-accent text-foreground',
    <Heading className={IC} />,
    'default',
    'sm',
    { className: 'gap-0 px-1.5' },
  ),
  site(
    'Knowledge base file viewer: View Vespa document',
    'components/knowledgeBase/viewer/FileViewerPanel.tsx:351',
    `${BTN} size-8 rounded-md text-muted-foreground`,
    'bg-secondary text-foreground',
    <Database className={IC} />,
    'default',
    'icon',
  ),
  site(
    'SDLC folder page Comments',
    'routes/SdlcScreen/SdlcFolderPage.tsx:1540',
    `${BTN} size-7 rounded-md text-muted-foreground`,
    'bg-muted text-foreground',
    <MessageSquare className={IC} />,
    'default',
    'icon-sm',
    { className: 'shrink-0' },
  ),
  site(
    'Agent prompt versions Compare',
    'routes/AIScreen/library/agents/detail/persona/AgentPromptVersions.tsx:115',
    `${BTN} h-6 rounded-md px-1.5 text-xs font-medium text-muted-foreground`,
    'bg-muted text-foreground',
    null,
    'default',
    'xs',
    { text: 'Compare', className: 'shrink-0' },
  ),
  site(
    'Apps screen: About Xyne Apps',
    'routes/AppsScreen/AppsScreen.tsx:461',
    `${BTN} rounded-md px-1.5 py-2 text-muted-foreground`,
    'bg-muted text-foreground',
    <Info className={IC} />,
    'default',
    'icon-sm',
    { className: 'mb-1 ml-auto' },
  ),
];

const GREY_SIZED: readonly Site[] = [
  site(
    'SDLC files: Discussions (header)',
    'routes/SdlcScreen/SdlcFileList.tsx:1191',
    `${BTN} size-[30px] rounded-lg border border-border text-foreground`,
    'bg-muted',
    <MessageCircle className={IC} />,
    'outline',
    'icon',
  ),
  site(
    'SDLC tracks: Discussions (header pill)',
    'routes/SdlcScreen/SdlcScreen.tsx:3592',
    `${BTN} h-[30px] gap-1.5 rounded-lg border border-border px-3 text-[12.5px] font-semibold text-foreground`,
    'bg-muted',
    <MessageCircle className='size-[14px]' />,
    'outline',
    'sm',
    { text: 'Discussions', className: 'ml-0.5 h-[30px] shrink-0' },
  ),
  site(
    'Daily brief Raw / Rendered',
    'routes/DailyBriefScreen/DailyBriefScreen.tsx:595',
    `${BTN} rounded-[8px] border border-border px-3 py-1.5 text-[13px] text-muted-foreground`,
    'bg-accent text-foreground',
    null,
    'outline',
    'lg',
    { text: 'Raw', className: 'mr-1' },
  ),
];

const NO_FILL: readonly Site[] = [
  site(
    'Hover bar: Pin / Bookmark message',
    'components/Chat/HoverActionsToolbar/HoverActionsToolbar.tsx:465',
    `${BTN} size-7 rounded-md text-muted-foreground`,
    'text-foreground',
    <Bookmark className={IC} />,
    'default',
    'icon-sm',
  ),
  site(
    'Workspace item header: Comments',
    'components/workspaceItems/WorkspaceSurface.tsx:153',
    `${BTN} size-7 rounded text-muted-foreground`,
    'text-foreground',
    <MessageSquare className={IC} />,
    'default',
    'icon-sm',
  ),
  site(
    'Workspace comment: Resolve',
    'components/workspaceItems/CommentsPanel.tsx:133',
    `${BTN} size-5 rounded text-muted-foreground`,
    '',
    <Check className='size-3.5' />,
    'default',
    'icon-xs',
    { className: 'ml-auto' },
  ),
  site(
    'SDLC folder tree: Conversations',
    'routes/SdlcScreen/SdlcFolderPage.tsx:596',
    `${BTN} size-6 rounded-md text-muted-foreground`,
    'text-sidebar-accent-foreground',
    <MessageCircle className='size-3.5' />,
    'default',
    'icon-xs',
  ),
  site(
    'SDLC files row: Discussions about <name>',
    'routes/SdlcScreen/SdlcFileList.tsx:1580',
    `${BTN} size-7 rounded-md text-muted-foreground`,
    'bg-background text-foreground',
    <MessageCircle className={IC} />,
    'default',
    'icon-sm',
  ),
  site(
    'SDLC knowledge Pin / Unpin',
    'routes/SdlcScreen/SdlcKnowledgeSection.tsx:78',
    `${BTN} h-7 gap-1.5 rounded-md border bg-background px-2.5 text-xs font-medium text-muted-foreground`,
    '',
    <Pin size={13} />,
    'outline',
    'sm',
    { text: 'Pin', className: 'shrink-0' },
  ),
  site(
    'Call detail: Transcript',
    'routes/CallDetailScreen/CallDetailScreen.tsx:830',
    `${BTN} size-8 rounded-xl border border-border/70 text-muted-foreground`,
    'text-foreground',
    <PanelRight className={IC} />,
    'outline',
    'icon',
  ),
  site(
    'Recording detail: Transcript',
    'routes/RecordingDetailV2Screen/RecordingDetailV2Screen.tsx:1697',
    `${BTN} size-8 rounded-xl border border-border/70 text-muted-foreground`,
    'text-foreground',
    <PanelRight className={IC} />,
    'outline',
    'icon',
  ),
  site(
    'Recording detail: Show video',
    'routes/RecordingDetailV2Screen/components/RecordingVideo.tsx:53',
    `${BTN} size-8 rounded-full border border-border bg-card text-muted-foreground`,
    '',
    <Video size={14} />,
    'outline',
    'icon',
    { className: 'shrink-0 rounded-full bg-card' },
  ),
];

const quickReaction = (pressed: boolean): ReactElement => (
  <span
    className={cn(
      BTN,
      'size-7 rounded hover:bg-accent',
      pressed && 'border border-action-primary bg-accent',
    )}
  >
    <span aria-hidden>👍</span>
  </span>
);

const reaction = (pressed: boolean, quick: boolean): ReactElement => (
  <Toggle
    variant='reaction'
    pressed={pressed}
    size={quick ? 'icon-sm' : 'xs'}
    aria-label={quick ? 'Quick reaction' : 'Reaction chip'}
  >
    <span aria-hidden>👍</span>
    {!quick && <span>3</span>}
  </Toggle>
);

const otherGroups: readonly StoryGroup[] = [
  {
    id: 'grey-same',
    name: 'Already grey when pressed, same size',
    category: 'Unchanged looks',
    sites: 8,
    where: GREY_SAME.map(s => s.file),
    before: oldDraw(GREY_SAME),
    now: newDraw(GREY_SAME),
    kind: 'none',
    mapping: "variant='default' size='icon-sm' | 'icon' | 'sm' | 'xs' (per site, as drawn)",
    what: 'Nothing visible when pressed: the old pressed look was already the grey fill with ink, at the size the package gives (28, 32 or 24px). Rest and hover take the stock muted ink and hover fill (T5). The discussion title keeps its amber "offered" highlight as a call-site class (Q4); the panel openers keep aria-pressed (T1). Seven tags draw eight sites (Wrap and Pages share one).',
    why: 'These were the closest to stock before the migration (plan measurements, 19 Dec). Ruled 21 Dec: T5 states, T3 sizes.',
    decision: D_T5,
  },
  {
    id: 'grey-sized',
    name: 'Already grey, now on a package size',
    category: 'Unchanged looks',
    sites: 3,
    where: GREY_SIZED.map(s => s.file),
    before: oldDraw(GREY_SIZED),
    now: newDraw(GREY_SIZED),
    kind: 'look',
    mapping: "variant='outline' size='icon' | 'sm' | 'lg' (per site, as drawn)",
    what: 'Pressed is still the grey fill. The header Discussions icon goes from 30×30 to the 32px `icon` size (btn10). Daily brief Raw goes from 33.5px to the 36px `lg` size. The track Discussions pill is outline `sm` with its explicit 30px height still passed as a className at HEAD.',
    why: "Sizes follow the Button size pass (e20d869448): in-between heights snap to the nearest package size. The pill's hand-set height is a leftover from that pass.",
    decision: D_BTN10,
  },
  {
    id: 'no-fill',
    name: 'Pressed had no fill: now the grey fill',
    category: 'Pressed look',
    sites: 10,
    where: NO_FILL.map(s => s.file),
    before: oldDraw(NO_FILL),
    now: newDraw(NO_FILL),
    kind: 'look',
    mapping:
      "variant='default' | 'outline', size='icon-xs' | 'icon-sm' | 'icon' | 'sm' (per site, as drawn)",
    what: 'Pressed was darker ink only, a white fill, or no pressed look at all (the knowledge Pin, Show video and Resolve only swapped their icon or label). All now show the grey fill with ink and report aria-pressed. The transcript openers, Workspace Comments and Resolve gained aria-pressed. Nine tags draw ten sites (the hover bar draws bookmark and pin).',
    why: 'Neutral pressed fill ruled 21 Dec (T1 keeps panel openers as Toggles); Resolve is one label with pressed meaning resolved (T8).',
    decision: D_T1,
  },
  {
    id: 'reaction',
    name: 'Reactions: the one coloured pressed look',
    category: 'Variants',
    sites: 2,
    where: [
      'components/Chat/ReactionToggle/ReactionToggle.tsx:33',
      'components/Chat/FrequentEmojis/InlineQuickReactions.tsx:44',
    ],
    before: (
      <Stack>
        <Pair
          label='Message chip (a button, h-6 rounded-full)'
          idle={
            <span className={cn(BTN, 'h-6 gap-1 rounded-full bg-muted px-2 text-sm')}>👍 3</span>
          }
          on={
            <span
              className={cn(
                BTN,
                'h-6 gap-1 rounded-full border border-action-primary bg-accent px-2 text-sm',
              )}
            >
              👍 3
            </span>
          }
        />
        <Pair
          label='Quick reaction (size-7 rounded)'
          idle={quickReaction(false)}
          on={quickReaction(true)}
        />
      </Stack>
    ),
    now: (
      <Stack>
        <Pair label='Message chip (xs)' idle={reaction(false, false)} on={reaction(true, false)} />
        <Pair
          label='Quick reaction (icon-sm)'
          idle={reaction(false, true)}
          on={reaction(true, true)}
        />
      </Stack>
    ),
    kind: 'none',
    mapping: "variant='reaction' size='xs' | 'icon-sm'",
    what: 'Reacted keeps an accent fill with an action-colour border (green in Classic, blue in Midnight), so nothing changes visibly. The chip is 24px and the hover-bar reaction 28px square, as before. The reaction variant lives only in the Toggle, so ToggleGroup never gets it.',
    why: 'Ruled 22 Dec: reactions keep their original tokens, the one exception to the neutral pressed fill. The wrapper keeps its name, ReactionToggle (ruled 23 Dec: "keep the file as it was, no change"). The old classes are main\'s exact ones.',
    decision: {
      id: 'reaction',
      note: 'Reactions are the one exception to the neutral pressed fill (22 Dec). The ReactionToggle wrapper keeps its name and contents (23 Dec).',
      state: 'ruled',
    },
  },
  {
    id: 'sizes',
    name: 'Size scale',
    category: 'Sizes',
    sites: 'all 66 Toggles',
    before: (
      <Pair
        label='Hand-sized by padding (p-1.5), classes or h-/size-'
        idle={
          <span className={cn(BTN, 'size-[26px] rounded-md text-muted-foreground')}>
            <Bold className='size-4' />
          </span>
        }
        on={
          <span className={cn(BTN, 'size-[26px] rounded-md bg-muted text-foreground')}>
            <Bold className='size-4' />
          </span>
        }
      />
    ),
    now: ({ size }): ReactElement => (
      <Pair
        label={`size='${size ?? 'icon-sm'}'`}
        idle={
          <Toggle size={(size ?? 'icon-sm') as ToggleSize} aria-label='idle'>
            <Bold />
          </Toggle>
        }
        on={
          <Toggle size={(size ?? 'icon-sm') as ToggleSize} pressed aria-label='pressed'>
            <Bold />
          </Toggle>
        }
      />
    ),
    knobs: [
      {
        id: 'size',
        label: 'Size',
        options: ['icon-xs', 'icon-sm', 'icon', 'default', 'xs', 'sm', 'lg'],
        default: 'icon-sm',
      },
    ],
    where: [
      'icon-sm (28): the composer, mobile and most icon toggles',
      'icon-xs (24): the email toolbar, Resolve, folder-tree Conversations',
      'icon (32): Discussions, transcripts, Vespa, Show video (btn10)',
      'xs (24), sm (28), default (32), lg (36): the text toggles',
    ],
    kind: 'look',
    what: 'Toggles took their size from padding or hand-set classes; every one now takes a package Button size name: xs 24, sm 28, default 32, lg 36, xl 40, and the squares icon-xs, icon-sm, icon, icon-lg, icon-xl. The dashboard wrapper passes the names through (no one-step size map: the Toggle had no older callers).',
    why: 'Ruled 21 Dec (T3): one shared scale with the package Button; in-between heights snapped nearest, ties toward 32, in the Button size pass (23 Dec). One explicit height is left: the track Discussions pill (h-[30px]).',
    decision: D_T3,
  },
  {
    id: 'switch-held',
    name: 'Filters drawn as switches (held)',
    category: 'Left for later',
    sites: 7,
    where: [
      'components/Activity/ActivityListView/ActivityListView.tsx:981',
      'components/Tickets/TicketActivity/TicketActivity.tsx:879',
      'components/Tickets/TicketFilters/Submenus/UserSubmenu/UserSubmenu.tsx:360',
      'routes/CallHistoryScreen/CallHistorySearchPanel.tsx:387',
      'routes/CallHistoryV2Screen/CallHistoryV2Screen.tsx:717',
      'routes/ClawAgentsScreen/ClawMetricsScreen.tsx:90',
      'components/Composer/ComposerControls.tsx:136 (Fast mode)',
    ],
    before: (
      <p className='max-w-md text-sm text-muted-foreground'>
        Six filters are drawn as switches, and Fast mode is a pill with role=switch. Their analytics
        events come from the switch.
      </p>
    ),
    now: (
      <p className='max-w-md text-sm text-muted-foreground'>
        Unchanged by the Toggle work: they stay Switches, and Fast mode stays a pill. Moving them to
        Toggle would change their analytics event shape.
      </p>
    ),
    kind: 'none',
    later: true,
    what: 'Nothing moved. The 7 sites that look and read as switches stay out of the Toggle migration; the plan sent 30 other pressed buttons that look nothing like a Toggle (call bar, media on video, stars, password eyes, the find bar) to Button and 2 to Badge, and the reactions went back to the Toggle on 21 Dec.',
    why: 'Held on 21 Dec (T6, Q2) because it would change their analytics events; "Looks first" (20 Dec) applies to Toggle only.',
    decision: {
      id: 'T6',
      note: 'Switch-drawn filters stay as they are; Fast mode is held with the switches (21 Dec).',
      state: 'ruled',
    },
  },
];

export const TOGGLE_STORY: ComponentStory = {
  id: 'toggle',
  status: 'migrated',
  summary:
    'Every Toggle takes one neutral pressed look on a package size: 66 tags (68 sites) on ui/Toggle; 46 sites pressed in a colour before (45 Toggles and the Insert image Button); reactions keep their own variant; 7 switch-drawn filters are held.',
  artifact: ARTIFACT,
  migration: {
    from: 'Hand-rolled <button aria-pressed> and Buttons with per-site pressed classes (no shared Toggle on main)',
    wrapper: '@/components/ui/Toggle (logic only: pressed, one label, tooltip, track)',
    to: '@xyne/ui/components/toggle',
    removed: [
      'buttonClass() in the chat, mobile and email editor toolbars',
      'per-site pressed classes (bg-primary, text-primary, coral, blue, red and indigo tints)',
    ],
    note: 'Sites keep aria-pressed and their data-track-* events; the reaction chip and quick reaction use the Toggle-only reaction variant through the ReactionToggle wrapper.',
  },
  groups: [...pressedGroups, ...otherGroups],
  behaviour: [
    {
      id: 'aria-pressed',
      title: 'aria-pressed added',
      before:
        'Compare, the email align buttons, the error-report mic, "problems only", the transcript openers, Workspace Comments and Resolve had no aria-pressed.',
      now: 'All of them report their pressed state.',
      why: 'One dashboard ui/Toggle with pressed and onPressedChange (T9, ruled 21 Dec).',
      decision: { id: 'T9', note: 'One ui/Toggle, logic only.', state: 'ruled' },
    },
    {
      id: 'one-label',
      title: 'One label for both states',
      before:
        'Labels swapped with the state: "Add title" / "Remove title", "Enter focus mode" / "Exit focus mode", "Enable microphone" / "Disable microphone", "Open transcript" / "Close transcript", "Show comments" / "Hide comments", "Reopen" / "Resolve".',
      now: 'The label is fixed ("Discussion title", "Focus mode", "Microphone", "Transcript", "Comments", "Resolve") and the state is aria-pressed. The event label keeps the old wording through the track prop.',
      why: 'A toggle keeps one label and uses aria-pressed (T9, ruled 21 Dec; D7 of the Selectors ruling).',
      decision: { id: 'T9', note: 'One label; the state is aria-pressed.', state: 'ruled' },
    },
    {
      id: 'panel-openers',
      title: 'Panel openers keep aria-pressed',
      before:
        'The plan counted 11 buttons that open a side panel; the proposal was to give them aria-expanded.',
      now: 'They migrated as Toggles and keep aria-pressed.',
      why: "Changed on the user's go, 21 Dec (T1).",
      decision: D_T1,
    },
    {
      id: 'insert-image',
      title: 'Insert image is a Button',
      before: 'A toggle-styled button (grey fill and coral icon while open).',
      now: 'A ghost Button with aria-haspopup and aria-expanded at EditorToolbar.tsx:366; its open state replaces pressed.',
      why: 'It opens a popup, so it is not a toggle (Q6, ruled 21 Dec).',
      decision: {
        id: 'Q6',
        note: 'Insert image becomes a ghost Button with aria-expanded.',
        state: 'ruled',
      },
    },
    {
      id: 'resolve',
      title: 'Comment Resolve is a Toggle',
      before: 'A plain button with no pressed state; the label swapped between Resolve and Reopen.',
      now: 'A Toggle: pressed means resolved, one label, the event label keeps Reopen / Resolve.',
      why: 'Ruled T8 (21 Dec).',
      decision: { id: 'T8', note: 'Resolve is a Toggle with one label.', state: 'ruled' },
    },
  ],
  decisions: [
    {
      title: 'Pressed colour',
      detail:
        'Ruled neutral on 21 Dec; on 23 Dec the user kept the applied migration for all 8 coloured groups. They stay drawn above so a later design-system variant can be weighed.',
      activeColor: true,
      state: 'ruled',
      picked: 'Neutral grey fill (applied)',
      options: [
        {
          label: 'Neutral grey fill (applied)',
          preview: (
            <Toggle pressed aria-label='neutral'>
              <Bold />
            </Toggle>
          ),
          note: 'Picked. Every pressed Toggle takes the grey fill with ink.',
        },
        {
          label: 'A coral-pressed or tint variant',
          note: 'Not built, and not chosen. A later design-system change can add one.',
        },
      ],
    },
    {
      title: 'Reaction toggles',
      detail:
        'Ruled 22 Dec: reactions keep their original tokens, the one exception to the neutral pressed fill. 23 Dec: the ReactionToggle wrapper keeps its name and contents.',
      state: 'ruled',
      picked: 'Keep the original tokens (reaction variant)',
      options: [
        {
          label: 'Keep the original tokens (reaction variant)',
          preview: reaction(true, false),
          note: 'Picked. Accent fill with an action-colour border.',
        },
        {
          label: 'Neutral pressed fill like the rest',
          note: 'Considered, not chosen.',
        },
      ],
    },
    {
      title: 'Sizes',
      detail:
        'Ruled 21 Dec (T3): the Toggle takes the package Button size set; the Button size pass snapped in-between heights (23 Dec).',
      state: 'ruled',
      picked: 'The package Button size set',
      options: [
        {
          label: 'The package Button size set',
          preview: (
            <Toggle size='icon-sm' pressed aria-label='icon-sm'>
              <Bold />
            </Toggle>
          ),
          note: 'Picked. xs 24, sm 28, default 32, lg 36, xl 40; icon-xs to icon-xl.',
        },
        { label: 'A Toggle-only size ladder', note: 'Not chosen: one shared scale.' },
      ],
    },
    {
      title: 'Panel openers',
      detail: "Ruled on the user's go, 21 Dec (T1): they migrate as Toggles and keep aria-pressed.",
      state: 'ruled',
      picked: 'Toggle with aria-pressed',
      options: [
        { label: 'Toggle with aria-pressed', note: 'Picked.' },
        { label: 'Button with aria-expanded', note: 'The first proposal (D7); replaced by T1.' },
      ],
    },
  ],
  tokens: TOGGLE_TOKENS,
};
