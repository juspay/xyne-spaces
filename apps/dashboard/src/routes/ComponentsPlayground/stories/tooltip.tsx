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
  "D2 ruled the old gap of about 10px to stay, but commit 79ee8086a0 then took the package's 4px gap, so every tooltip sits 6px closer to its trigger. No ruling recorded for that later change.";
const GAP_WHAT = 'The bubble now sits 4px from its trigger instead of about 10px.';

export const TOOLTIP_STORY: ComponentStory = {
  id: 'tooltip',
  status: 'migrated',
  summary:
    'ui/Tooltip now draws the package Tooltip (Base UI). The bubble keeps its colours, size and arrow; it sits 6px closer to its trigger, and Escape, delay and z-layer rules were rebuilt.',
  artifact: 'https://claude.ai/artifact/7MND6ynYQ222F6vdthM3HC',
  groups: [
    {
      id: 'plain',
      name: 'Plain label',
      category: 'Content',
      sites: 177,
      where: ['literal strings on icon buttons'],
      kind: 'look',
      stage: 'center',
      mapping: "<Tooltip content='Archive'> over TooltipTrigger and TooltipContent",
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'D2',
        note: 'Gap between trigger and bubble (first ruled: keep about 10px).',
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
      sites: 156,
      where: ['names, dates, states'],
      kind: 'look',
      mapping: 'same wrapper, content={...}',
      what: GAP_WHAT,
      why: GAP_WHY,
      decision: {
        id: 'D2',
        note: 'Gap between trigger and bubble (first ruled: keep about 10px).',
        state: 'ruled',
      },
      ...dynamic,
    },
    {
      id: 'shortcut',
      name: 'Label with shortcut',
      category: 'Content',
      sites: 21,
      where: ['ShortcutTooltip and ShortcutHint'],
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
      sites: 18,
      where: ['TruncatedTooltip, opens after 500ms and only when the text is clipped'],
      kind: 'logic',
      mapping: 'TruncatedTooltip keeps its clip check and opens a package Tooltip with delay 500',
      what: 'Nothing visible apart from the gap.',
      why: 'The wrapper keeps the clip check; the package tooltip does the drawing.',
      ...truncated,
    },
    {
      id: 'capped',
      name: 'Width-capped, wraps',
      category: 'Content',
      sites: 14,
      where: ['own max-w-*, e.g. ScheduleCallModal max-w-60'],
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
      sites: 11,
      where: ['AIFeaturesTab, NotionMigration, OverviewTab, CalendarWeekView'],
      kind: 'look',
      mapping: 'content as JSX',
      what: GAP_WHAT,
      why: GAP_WHY,
      ...rich,
    },
    {
      id: 'menu-trigger',
      name: 'Wraps a menu or popover trigger',
      category: 'Contexts',
      sites: 8,
      where: ['DropdownMenuTrigger or Popover.Trigger as the child'],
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
      sites: 5,
      where: ['CanvasTab (4), AgentDetailHeaderV2'],
      kind: 'look',
      mapping: "className='px-2 py-1 text-[11px]'",
      what: GAP_WHAT,
      why: GAP_WHY,
      ...compact,
    },
    {
      id: 'reaction-chip',
      name: 'Popover-coloured (reaction chip)',
      category: 'Contexts',
      sites: 2,
      where: ['MessageBubble reaction chip', 'StatusIndicator (a direct Radix tooltip)'],
      kind: 'logic',
      mapping: 'showArrow={false}, popover classes on the tooltip wrapper',
      what: 'The chip keeps its bordered popover look through the wrapper. The StatusIndicator card is still raw Radix. A hover card is planned later.',
      why: 'D7: the reaction chip stays on the tooltip wrapper for now.',
      decision: {
        id: 'D7',
        note: 'Reaction chip stays a tooltip until a hover card exists.',
        state: 'ruled',
      },
      ...chip,
    },
  ],
  behaviour: [
    {
      id: 'tooltip-escape',
      title: 'Escape inside dialogs',
      before: 'A Radix tooltip open inside a dialog took the first Escape.',
      now: 'The Dialog and Drawer guard keeps that: the first Escape closes the tooltip, the next closes the dialog. The tooltip marks Escape as handled while open.',
      why: 'D4 (ruled) and commit 42a53ab115.',
      decision: {
        id: 'D4',
        note: 'Escape in a dialog closes only the tooltip first, as today.',
        state: 'ruled',
      },
    },
    {
      id: 'tooltip-delay',
      title: 'Open delay and skip delay',
      before: 'Each Radix tooltip took delayDuration (default 0) and skipDelayDuration.',
      now: 'The root TooltipProvider owns the skip delay; each tooltip still passes delayDuration as the package delay. The per-tooltip skipDelayDuration is ignored.',
      why: 'Base UI puts the skip delay on the provider. No ruling recorded; the stock model was kept.',
    },
    {
      id: 'tooltip-z',
      title: 'Layer above dialogs',
      before: 'Radix tooltips sat at z-60, above z-50 dialogs.',
      now: 'The wrapper passes z-60 (or the Cmd+K layer from OverlayZIndexContext) as the Positioner class.',
      why: 'D1 (ruled): positionerClassName and showArrow are temporary props that go once the popups are on Base UI.',
      decision: {
        id: 'D1',
        note: 'The package Tooltip exposes the Positioner class and arrow, both temporary.',
        state: 'ruled',
      },
    },
    {
      id: 'tooltip-title',
      title: 'Duplicate native titles removed',
      before: '7 sites had a title= that repeated the tooltip text, so the browser showed two.',
      now: 'Those 7 titles are gone.',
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
