import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/utils/classNames';
import { DECISIONS, POPOVER_TOKENS } from '../playgrounds/PopoverPlayground';
import type { ComponentStory, Knob, KnobValues } from './types';

const FIELD =
  'flex h-8 w-full items-center rounded-md border border-input bg-transparent px-2 text-sm';

const Trigger = (): ReactElement => (
  <span className='inline-flex h-8 items-center rounded-md border border-input bg-background px-3 text-sm'>
    Open popover
  </span>
);

const Body = ({ kind }: { kind: string }): ReactNode => (
  <>
    <div className='flex flex-col gap-0.5'>
      <div className='font-medium'>Dimensions</div>
      <div className='text-muted-foreground'>Set the dimensions for the layer.</div>
    </div>
    {kind === 'form' && (
      <div className='mt-2 flex flex-col gap-2'>
        <span className={FIELD}>100%</span>
        <span className={FIELD}>25px</span>
      </div>
    )}
  </>
);

/**
 * The open card drawn in place under its trigger. The old Radix card and the package card share
 * these classes: w-fit, rounded-md, border, p-4, shadow-md, bg-popover.
 */
const Card = ({
  kind = 'text',
  className,
  arrow = false,
}: {
  kind?: string;
  className?: string;
  arrow?: boolean;
}): ReactElement => (
  <div className='flex flex-col items-start gap-1'>
    <Trigger />
    <div
      className={cn(
        'relative w-fit rounded-md border bg-popover p-4 text-sm text-popover-foreground shadow-md',
        className,
      )}
    >
      {arrow && (
        <span className='absolute -top-1 left-6 size-2 rotate-45 border-t border-l bg-popover' />
      )}
      <Body kind={kind} />
    </div>
  </div>
);

const List = ({ className }: { className?: string }): ReactElement => (
  <div className='flex flex-col items-start gap-1'>
    <Trigger />
    <ul
      className={cn(
        'w-56 rounded-md border bg-popover p-0 text-sm text-popover-foreground shadow-md',
        className,
      )}
    >
      {['Rename', 'Duplicate', 'Move to…'].map(i => (
        <li key={i} className='px-3 py-1.5'>
          {i}
        </li>
      ))}
    </ul>
  </div>
);

const CONTENT_KNOB: Knob = {
  id: 'content',
  label: 'content',
  options: ['text', 'form'],
  default: 'text',
};

export const POPOVER_STORY: ComponentStory = {
  id: 'popover',
  status: 'migrated',
  summary:
    'Every Popover is on the package Popover (Base UI), through ui/Popover and PopoverParts. The card looks the same; what changed is behaviour: focus, Tab and dismiss rules were rebuilt on top of Base UI, and hosts above z-50 lift the layer per site. No Radix Popover is left: HandoffPopoverContent and @radix-ui/react-popover are removed (cba0179148). Every Select is on the package Select too: the usual 36px trigger keeps its height with 8px corners, lists have 28px rows and fit their longest option, and the old Radix Select is gone.',
  artifact: 'https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1',
  migration: {
    from: 'Radix Popover in ui/Popover and PopoverParts',
    wrapper:
      '@/components/ui/Popover (logic only: dismiss and focus handlers, positionerClassName)',
    to: '@xyne/ui/components/popover',
    removed: ['HandoffPopoverContent', '@radix-ui/react-popover'],
    note: 'Sites keep their imports; only the wrapper changed. Hosts above z-50 pass positionerClassName.',
  },
  groups: [
    {
      id: 'default',
      name: 'Default card',
      category: 'Surfaces',
      sites: '125 files',
      where: ['86 files through ui/Popover, 42 through PopoverParts (125 together)'],
      kind: 'none',
      stage: 'center',
      mapping: '<Popover trigger={...}>...</Popover> (ui/Popover over the package)',
      what: 'Nothing visible. The old Radix card was already w-fit, rounded-md, 1px border, p-4 and shadow-md; the package card has the same classes and no ring.',
      why: "P6: today's card look became the package's, so the wrapper adds no classes of its own.",
      decision: {
        id: 'P6',
        note: "The package card carries today's look, so ui/Popover draws nothing itself. Ruled.",
        state: 'ruled',
      },
      before: <Card />,
      now: (k: KnobValues) => <Card kind={k['content'] ?? 'text'} />,
      knobs: [CONTENT_KNOB],
    },
    {
      id: 'flush',
      name: 'Flush list (p-0)',
      category: 'Surfaces',
      sites: 'many',
      where: ['pickers and menus on a popover with their own padding, w-56 to w-[512px]'],
      kind: 'none',
      mapping: "className='w-56 p-0'",
      what: 'Nothing visible. Sites keep their own width and padding through className.',
      why: 'Layout stays with the site; the package card only supplies the surface.',
      before: <List />,
      now: <List />,
    },
    {
      id: 'direct-radix',
      name: 'Former direct-Radix popovers',
      category: 'Surfaces',
      sites: '42 files',
      where: ['files that composed Radix Popover themselves, now on PopoverParts'],
      kind: 'logic',
      mapping: 'PopoverParts import; site radius, border, shadow, background and z classes dropped',
      what: 'The sites drop their own surface classes and take the package card. The look is the same where the old classes matched it.',
      why: 'Commit 4986dccd5c. The sites on a raised host pass their old z through positionerClassName.',
      before: <Card />,
      now: <Card />,
    },
    {
      id: 'above-z50',
      name: 'Host above z-50',
      category: 'Contexts',
      sites: 8,
      where: [
        'DesignShareButton.tsx:63 (z-80)',
        'HoverActionsToolbar.tsx:568 (z-60)',
        'Info.tsx:710 (z-100)',
        'FlowPlanNodes.tsx:143 (z-9999)',
        'CallTriggerModal.tsx:272 (z-1000)',
        'ParticipantTile.tsx:480 (z-90)',
        'ParticipantsSidebar.tsx:725 (z-80)',
        'TopicsFilterBar.tsx:156 (z-10000)',
        'plus two shared pass-throughs, LinkPopover.tsx:118 and BasePopoverSelector.tsx:207 (a zIndexClass prop)',
      ],
      kind: 'logic',
      mapping: "positionerClassName='z-80' (temporary, per site)",
      what: 'Nothing visible. The old card sat at z-60; the package card sits at z-50, so the sites on a raised host pass their layer in explicitly.',
      why: "The popup's own z cannot lift the Positioner, so a prop was added. It is temporary: it goes in the Combobox and hover-card waves.",
      decision: {
        id: 'positionerClassName',
        note: 'Kept for now, explicit per site; removed with Tooltip’s in the Combobox and hover-card waves.',
        state: 'ruled',
      },
      before: <Card />,
      now: <Card />,
    },
    {
      id: 'arrow',
      name: 'Arrow and built-in close button',
      category: 'Surfaces',
      sites: '6 API-change sites',
      kind: 'look',
      mapping: 'showArrow, showClose and position props dropped from the wrapper',
      what: 'The old wrapper could draw an arrow and a close X on the card. The package Popover has neither, so the few sites that used them draw their own or went without.',
      why: 'The wrapper API change forced those six sites to change in commit b55e5c0280. No ruling about the arrow itself was recorded; the package card has none and no site asked for it back.',
      before: <Card arrow />,
      now: <Card />,
    },
    {
      id: 'radix-gone',
      name: 'Radix Popover removed',
      category: 'Removed',
      sites: 0,
      where: ['no file imports @radix-ui/react-popover any more'],
      kind: 'none',
      mapping:
        'HandoffPopoverContent deleted from ui/Popover; @radix-ui/react-popover dropped from apps/dashboard/package.json',
      what: 'Nothing visible. HandoffPopoverContent, a Radix Popover Content wrapper that nothing imported, is deleted with the dependency.',
      why: 'Cleanup ruled by the user on 27 Dec (cba0179148). The Radix popper marker stays in the overlay guards because Radix menus, tooltips and hover cards still use it.',
      decision: {
        id: 'Radix cleanup',
        note: 'Remove the old Radix Select, HandoffPopoverContent and both Radix packages, with nothing allowed to break. Ruled and committed 27 Dec.',
        state: 'ruled',
      },
      before: <Card />,
      now: <Card />,
    },
  ],
  behaviour: [
    {
      id: 'popover-focus',
      title: 'Focus stays on a clicked field after a popover closes',
      before:
        'Radix did not hand focus back to the trigger when a press or focus outside closed the popover.',
      now: "Same. A popover closed by a press or focus outside no longer returns focus to its trigger, and the dialog's keep-focus watcher waits for the press to end, so the click is not lost.",
      why: 'Commit d404c94b30: opening a second picker must keep the keyboard in the new list.',
    },
    {
      id: 'popover-tab',
      title: 'Tab moves past a search field whose popover never takes focus',
      before: 'Tab from a search field went straight to the next field.',
      now: 'Base UI adds focus guards around a popover, which made Tab walk through the list. Popups that leave focus in the field drop the guards and close when focus moves outside the popup, its anchor and its trigger.',
      why: 'Commit 03c21ff8f9. The package Popover gained an optional renderGuards prop for this.',
    },
    {
      id: 'popover-size',
      title: 'Popovers size from the Base UI variables',
      before: 'Width read the Radix trigger variables.',
      now: 'Width and height read --anchor-width and --available-height.',
      why: 'Commit d404c94b30: the Radix variables no longer exist (the Channel tabs list came out 269px instead of the trigger width).',
    },
    {
      id: 'popover-dismiss',
      title: 'Radix-style dismiss and focus handlers kept',
      before:
        'Sites vetoed closing with onPointerDownOutside, onFocusOutside, onInteractOutside and used focusRef and anchor.',
      now: 'ui/Popover rebuilds those handlers, trigger focus, anchors and fixed positioning on phones over Base UI.',
      why: 'Commit b55e5c0280: the 96 wrapper sites should not change when the library underneath does.',
    },
    {
      id: 'popover-escape',
      title: 'Escape and focus with dialogs',
      before: 'A Radix popup inside a dialog took the first Escape.',
      now: 'The shared guard in Dialog and Drawer lets the open popup, Radix or package, take the first Escape. A popover nested in a dialog (the Channel tabs picker in Preferences) closes on the first Escape and the dialog on the second. Menus whose items open a dialog leave focus in that dialog.',
      why: 'Commit 42a53ab115, found by QA; checked again on 28 Dec after the Radix Popover was removed.',
    },
  ],
  decisions: DECISIONS,
  tokens: POPOVER_TOKENS,
};
