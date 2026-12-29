import type { ReactElement, ReactNode } from 'react';
import { Archive } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { DECISIONS, TOOLTIP_TOKENS } from '../playgrounds/TooltipPlayground';
import type { ComponentStory, Knob, KnobValues } from './types';

/** The tooltip bubble: the old Radix classes and the package's agree on these. */
const BUBBLE =
  'relative inline-flex w-fit items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background';

const Hover = ({ label = 'Hover' }: { label?: string }): ReactElement => (
  <span className='rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground'>
    {label}
  </span>
);

const IconTrigger = (): ReactElement => (
  <span className='flex size-8 items-center justify-center rounded-md border border-border bg-background text-foreground'>
    <Archive className='size-4' aria-hidden />
  </span>
);

/** A tooltip pinned open above its trigger: the bubble, the gap (px) and the arrow, all static. */
const Pinned = ({
  content,
  trigger = <Hover />,
  gap,
  arrow = true,
  className,
}: {
  content: ReactNode;
  trigger?: ReactNode;
  gap: number;
  arrow?: boolean;
  className?: string | undefined;
}): ReactElement => (
  <div className='flex flex-col items-center'>
    <div className={cn(BUBBLE, className)}>
      {content}
      {arrow && (
        <span className='absolute -bottom-1 left-1/2 size-2.5 -translate-x-1/2 rotate-45 rounded-[2px] bg-foreground' />
      )}
    </div>
    <div style={{ height: gap }} />
    {trigger}
  </div>
);

/** Distance bubble-to-trigger: ~10px with Radix, 4px (the package gap) now. */
const OLD_GAP = 10;
const NEW_GAP = 4;

/** The avatar status card pinned open to the right of a 20px emoji trigger. Before is the old Radix card
 *  (popover fill, text-sm, bottom-aligned, 12px away); now is the package bubble (centred, 4px away). */
const StatusTip = ({ before, gap }: { before: boolean; gap: number }): ReactElement => (
  <div className={cn('flex', before ? 'items-end' : 'items-center')}>
    <span className='inline-flex size-5 items-center justify-center text-sm leading-none'>🌴</span>
    <div style={{ width: gap }} />
    <div
      className={cn(
        'relative max-w-48 text-center',
        before
          ? 'rounded-lg bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg'
          : 'rounded-md bg-foreground px-3 py-1.5 text-xs text-background',
      )}
    >
      <div className='flex items-center justify-center gap-1 font-medium wrap-break-word'>
        🌴 On vacation
      </div>
      <div className={cn('mt-1 text-xs', before ? 'text-muted-foreground' : 'opacity-70')}>
        Until 6:20 AM
      </div>
      <span
        className={cn(
          'absolute size-2.5 rotate-45 rounded-[2px]',
          before
            ? '-left-1 bottom-1.5 bg-popover'
            : '-left-1 top-1/2 -translate-y-1/2 bg-foreground',
        )}
      />
    </div>
  </div>
);

const Pair = (
  content: ReactNode,
  trigger?: ReactNode,
  className?: string,
): { before: ReactElement; now: ReactElement } => ({
  before: <Pinned content={content} trigger={trigger} gap={OLD_GAP} className={className} />,
  now: <Pinned content={content} trigger={trigger} gap={NEW_GAP} className={className} />,
});

const LONG =
  'Calls scheduled outside working hours are sent as tentative so attendees can decline without a conflict.';

/** Text-only groups under "Left for later" have nothing to draw. */
const LATER_NOTE = (
  <span className='text-xs text-muted-foreground'>Nothing to draw: not part of this PR.</span>
);

const GAP_KNOB: Knob = { id: 'gap', label: 'gap', options: ['4', '10'], default: '4' };

const plain = Pair('Archive', <IconTrigger />);
const dynamic = Pair('Last edited by Priya Shah · 2h ago');
const shortcut = Pair(
  <>
    Search <span className='opacity-60'>⌘K</span>
  </>,
);
const truncated = Pair(
  'Quarterly roadmap review with the platform team',
  <span className='block max-w-32 truncate text-xs text-foreground'>
    Quarterly roadmap review with the platform team
  </span>,
);
const capped = Pair(LONG, undefined, 'max-w-60 whitespace-normal');
const rich = Pair(
  <span className='flex flex-col gap-1'>
    <span className='font-medium'>Notion migration</span>
    <span className='opacity-80'>42 pages · 3 databases · last run 2h ago</span>
  </span>,
);
const menu = Pair('More actions', <Hover label='⋯ menu trigger' />);
const compact = Pair('Shared canvas', undefined, 'px-2 py-1 text-[11px]');
const chip = {
  before: (
    <Pinned
      content='👍 Priya, Alex and 3 others'
      trigger={<Hover label='👍 5' />}
      gap={OLD_GAP}
      arrow={false}
      className='border border-border bg-popover text-popover-foreground shadow-md'
    />
  ),
  now: (
    <Pinned
      content='👍 Priya, Alex and 3 others'
      trigger={<Hover label='👍 5' />}
      gap={NEW_GAP}
      arrow={false}
      className='border border-border bg-popover text-popover-foreground shadow-md'
    />
  ),
};

const GAP_WHY =
  "tip1 (A) ruled the package's stock 4px gap everywhere. D2 had first kept the old gap of about 10px; commit 79ee8086a0 took the stock gap, so every tooltip sits 6px closer to its trigger.";
const GAP_WHAT = 'The bubble now sits 4px from its trigger instead of about 10px.';

export const TOOLTIP_STORY: ComponentStory = {
  id: 'tooltip',
  status: 'migrated',
  summary:
    'ui/Tooltip draws the package Tooltip (Base UI) and Radix Tooltip is gone. The bubble keeps its colours, size and arrow; it sits 6px closer to its trigger (stock 4px, tip1), and the avatar status card now takes the same bubble look. Escape, delay and z-layer rules were rebuilt. 436 tooltip uses at HEAD, counted by an AST scan of the wrapper imports (Tooltip, TruncatedTooltip, ShortcutTooltip) and sorted by their props and classes.',
  migration: {
    from: 'Radix Tooltip in ui/Tooltip and StatusIndicator',
    wrapper:
      '@/components/ui/Tooltip (logic only: content prop, delay, z-layer, Escape guard, aria-description from text, id lift onto the trigger, TruncatedTooltip clip check)',
    to: '@xyne/ui/components/tooltip',
    removed: ['@radix-ui/react-tooltip (dashboard dependency)'],
    note: 'Sites keep their imports and content prop; only the wrapper changed. StatusIndicator, the last direct Radix user, moved onto the wrapper (a1fb4079d3).',
  },
  artifact: 'https://claude.ai/artifact/7MND6ynYQ222F6vdthM3HC',
  groups: [
    {
      id: 'plain',
      name: 'Plain label',
      category: 'Content',
      sites: 221,
      where: [
        'EditorToolbar.tsx:221',
        'EmailEditorToolbar.tsx:431',
        'SupportScreen.tsx:3545',
        'ThreadPannel.tsx:1237',
        'ConversationHeader.tsx:153',
      ],
      kind: 'look',
      stage: 'center',
      mapping: "<Tooltip content='Archive'> over TooltipTrigger and TooltipContent",
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'tip1',
        note: 'Stock 4px gap everywhere (A). Replaces D2, which first kept about 10px.',
        state: 'ruled',
      },
      before: plain.before,
      now: (k: KnobValues) => (
        <Pinned content='Archive' trigger={<IconTrigger />} gap={Number(k['gap'] ?? 4)} />
      ),
      knobs: [GAP_KNOB],
    },
    {
      id: 'dynamic',
      name: 'Dynamic text',
      category: 'Content',
      sites: 128,
      where: [
        'TicketCard.tsx:96',
        'TicketListRow.tsx:188',
        'FlowGroupNode.tsx:266',
        'MergeTicketsDialog.tsx:64',
        'InputBox.tsx:2280',
      ],
      kind: 'look',
      mapping: 'same wrapper, content={...}',
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'tip1',
        note: 'Stock 4px gap everywhere (A). Replaces D2, which first kept about 10px.',
        state: 'ruled',
      },
      ...dynamic,
    },
    {
      id: 'shortcut',
      name: 'Label with shortcut',
      category: 'Content',
      sites: 26,
      where: [
        '15 ShortcutTooltip: AppNavigator.tsx:70, ImageViewer.tsx:338, FindBar.tsx:150',
        '11 Tooltip with a Kbd or ShortcutHint: ConversationHeader.tsx:129, BoardTicketNav.tsx:26',
      ],
      kind: 'look',
      mapping: 'TooltipContent with a Kbd (ghost)',
      what: "The shortcut keeps today's 60%-opacity text with no chip, so the bubble stays 27px tall. The gap shrinks as above.",
      why: 'D3 ruled the ghost Kbd. The gap change is the same as for plain labels.',
      decision: {
        id: 'D3',
        note: 'Shortcut keys in a tooltip stay as 60% text with no chip.',
        state: 'ruled',
      },
      ...shortcut,
    },
    {
      id: 'truncated',
      name: 'Truncation reveal',
      category: 'Content',
      sites: 15,
      where: [
        'TicketCard.tsx:635',
        'TicketListRow.tsx:215',
        'AboutAgentPanel.tsx:136',
        'MergeTicketsDialog.tsx:243',
        'DynamicFieldCell.tsx:47',
      ],
      kind: 'logic',
      mapping: 'TruncatedTooltip keeps its clip check and opens a package Tooltip with delay 500',
      what: 'Nothing visible apart from the gap.',
      why: 'The wrapper keeps the clip check; the package tooltip does the drawing. 15 callers; the wrapper’s own inner bubble is counted under Other.',
      ...truncated,
    },
    {
      id: 'capped',
      name: 'Width-capped, wraps',
      category: 'Content',
      sites: 14,
      where: [
        'ScheduleCallModal.tsx:1947',
        'EnvironmentsView.tsx:101',
        'SupportScreen.tsx:3687',
        'ControlButton.tsx:128',
        'CanvasList.tsx:2058',
      ],
      kind: 'none',
      mapping: "className='max-w-60'",
      what: 'Nothing visible. Sites with their own width cap keep it; uncapped tooltips are not limited to 320px.',
      why: 'D5: the wrapper passes max-w-none and text-balance, sites with their own max-w-* keep it.',
      decision: {
        id: 'D5',
        note: 'No 320px cap by default; sites with their own max-w keep it.',
        state: 'ruled',
      },
      ...capped,
    },
    {
      id: 'rich',
      name: 'Rich content',
      category: 'Content',
      sites: 10,
      where: [
        'AIFeaturesTab.tsx:156',
        'SearchResults.tsx:1460',
        'CreateFormModal.tsx:205',
        'ThreadTags.tsx:172',
        'RunOriginChip.tsx:46',
      ],
      kind: 'look',
      mapping: 'content as JSX',
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'tip1',
        note: 'Stock 4px gap everywhere (A). Replaces D2, which first kept about 10px.',
        state: 'ruled',
      },
      ...rich,
    },
    {
      id: 'menu-trigger',
      name: 'Wraps a menu or popover trigger',
      category: 'Contexts',
      sites: 8,
      where: [
        'MobileChatDirectory.tsx:191',
        'AddToStreamMenu.tsx:161',
        'StreamSwitcher.tsx:259',
        'TicketHeader.tsx:559',
        'CustomiseViewPopover.tsx:194',
      ],
      kind: 'logic',
      mapping: 'TooltipTrigger render={<DropdownMenuTrigger />} instead of asChild',
      what: 'Nothing visible apart from the gap.',
      why: 'Base UI composes with render instead of asChild.',
      ...menu,
    },
    {
      id: 'compact',
      name: 'Compact custom size',
      category: 'Contexts',
      sites: 11,
      where: ['RadarPanel.tsx:962 (6)', 'CanvasTab.tsx:878 (4)', 'AgentDetailHeaderV2.tsx:58'],
      kind: 'look',
      mapping: "className='px-2 py-1 text-[11px]'",
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'tip1',
        note: 'Stock 4px gap everywhere (A). Replaces D2, which first kept about 10px.',
        state: 'ruled',
      },
      ...compact,
    },
    {
      id: 'status-card',
      name: 'Avatar status card',
      category: 'Contexts',
      sites: 1,
      where: [
        'StatusIndicator.tsx (the one tooltip), drawn by 14 render sites with hover on: MessageBubble.tsx:1187, ConversationHeader.tsx:511, DmListItem.tsx:226, AppSidebar.tsx:937',
      ],
      kind: 'look',
      stage: 'center',
      mapping:
        "<Tooltip side='right' content={emoji + text + expiry}> (align centre, no sideOffset)",
      what: 'The card is now the package bubble: dark fill, text-xs, 4px from the emoji and centred on it so the arrow points at it for one- and two-line statuses. It was a white popover card with text-sm and a shadow, 12px away and bottom-aligned to the emoji. The expiry line is 70% of the bubble text colour, it flips near window edges instead of clipping, and the 5 sites with showOnHover off keep the plain title.',
      why: 'tip1 (A) ruled the stock 4px gap everywhere, and every migrated tooltip takes the package look. The expiry line was muted grey on the dark bubble (about 3.2:1), so it is 70% of the text colour instead.',
      decision: {
        id: 'tip1',
        note: 'Stock 4px gap everywhere (A), the status card included.',
        state: 'ruled',
      },
      before: <StatusTip before gap={12} />,
      now: (k: KnobValues) => <StatusTip before={false} gap={Number(k['gap'] ?? 4)} />,
      knobs: [GAP_KNOB],
    },
    {
      id: 'reaction-chip',
      name: 'Popover-coloured (reaction chip)',
      category: 'Contexts',
      sites: 1,
      where: ['MessageBubble.tsx:1949 reaction chip'],
      kind: 'logic',
      mapping: 'showArrow={false}, popover classes on the tooltip wrapper',
      what: 'The chip keeps its bordered popover look through the wrapper. A hover card is planned later.',
      why: 'D7: the reaction chip stays on the tooltip wrapper for now.',
      decision: {
        id: 'D7',
        note: 'Reaction chip stays a tooltip until a hover card exists.',
        state: 'ruled',
      },
      ...chip,
    },
    {
      id: 'other',
      name: 'The wrapper’s own bubble',
      category: 'Other',
      sites: 1,
      where: ['TruncatedTooltip.tsx:94, the bubble every TruncatedTooltip caller opens'],
      kind: 'none',
      stage: 'center',
      mapping: "className='max-w-sm whitespace-normal wrap-break-word'",
      what: 'Nothing visible apart from the gap. It is not a call site of its own: it fits no group above, so it is listed here.',
      why: 'The only wrapper use that is neither a feature call site nor one of the looks above; it carries its own max-w-sm cap, as D5 allows.',
      ...truncated,
    },
    {
      id: 'later-hover-card',
      name: 'Reaction chip becomes a hover card',
      category: 'Left for later',
      sites: 1,
      where: ['MessageBubble.tsx:1949'],
      before: LATER_NOTE,
      now: LATER_NOTE,
      kind: 'none',
      what: 'Nothing changes now: the chip stays on the tooltip wrapper with showArrow={false} and its bordered popover look.',
      why: 'D7 (ruled): it moves to a hover card once the hover-card wave exists.',
      later: true,
    },
    {
      id: 'later-temp-props',
      name: 'positionerClassName and showArrow leave the package',
      category: 'Left for later',
      sites: 2,
      where: [
        'Tooltip.tsx:169 passes positionerClassName',
        'MessageBubble.tsx:1949 passes showArrow={false}',
      ],
      before: LATER_NOTE,
      now: LATER_NOTE,
      kind: 'none',
      what: 'Nothing changes now: both props stay on the package TooltipContent for the wrapper and the reaction chip.',
      why: 'D1 (ruled): they are temporary and go in the Combobox and hover-card waves, once the z-layer wrapper default and the chip no longer need them.',
      later: true,
    },
    {
      id: 'later-titles',
      name: 'The other native title= attributes',
      category: 'Left for later',
      sites: 'listed, not counted',
      where: ['the title waves listed on the Tooltip plan page'],
      before: LATER_NOTE,
      now: LATER_NOTE,
      kind: 'none',
      what: 'Nothing changes now: only the 7 title= attributes that duplicated a Tooltip were deleted.',
      why: 'D6 (ruled): the remaining title= waves are separate work.',
      later: true,
    },
  ],
  behaviour: [
    {
      id: 'tooltip-escape',
      kind: 'hidden',
      title: 'Escape inside dialogs',
      before: 'A Radix tooltip open inside a dialog took the first Escape.',
      now: 'Same result with a different mechanism: the first Escape closes only the tooltip and the next closes the dialog. overlayGuard.ts (used by the Base UI Dialog, Drawer and SideSheet) and a keydown handler in the Tooltip wrapper do it, by marking Escape as handled while a tooltip is open.',
      why: 'D4 (ruled) and commit 42a53ab115.',
      decision: {
        id: 'D4',
        note: 'Escape in a dialog closes only the tooltip first, as today.',
        state: 'ruled',
      },
    },
    {
      id: 'tooltip-delay',
      kind: 'changed',
      title: 'Open delay and skip delay',
      before: 'Each Radix tooltip took delayDuration (default 0) and skipDelayDuration.',
      now: 'The root TooltipProvider owns the skip delay; each tooltip still passes delayDuration as the package delay. The per-tooltip skipDelayDuration is ignored.',
      why: 'Base UI puts the skip delay on the provider. No ruling recorded; the stock model was kept.',
    },
    {
      id: 'tooltip-z',
      kind: 'same',
      title: 'Layer above dialogs',
      before: 'Radix tooltips sat at z-60, above z-50 dialogs.',
      now: 'Tooltips still sit above dialogs: the wrapper passes z-60 (or the Cmd+K layer from OverlayZIndexContext) as the Positioner class instead of a class on the content.',
      why: 'D1 (ruled): positionerClassName and showArrow are the two temporary props left (79ee8086a0); they go in the Combobox and hover-card waves.',
      decision: {
        id: 'D1',
        note: 'The package Tooltip exposes the Positioner class and arrow, both temporary.',
        state: 'ruled',
      },
    },
    {
      id: 'tooltip-title',
      kind: 'changed',
      title: 'Duplicate native titles removed',
      before: '7 sites had a title= that repeated the tooltip text, so the browser showed two.',
      now: 'The 7 duplicate title= attributes are gone, so the browser no longer shows a second tooltip beside ours.',
      why: 'D6: only the duplicate titles were deleted this run; the other title waves are listed for later.',
      decision: {
        id: 'D6',
        note: 'Delete only the 7 titles that duplicate a Tooltip now.',
        state: 'ruled',
      },
    },
  ],
  decisions: DECISIONS,
  tokens: TOOLTIP_TOKENS,
};
