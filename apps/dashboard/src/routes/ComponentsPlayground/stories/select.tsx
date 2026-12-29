import type { ReactElement, ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@xyne/ui/components/select';
import { cn } from '@/utils/classNames';
import { DECISIONS, SELECT_TOKENS } from '../playgrounds/SelectPlayground';
import type { ComponentStory, Knob, KnobValues } from './types';

const ROLES = ['Owner', 'Admin', 'Editor', 'Viewer'] as const;
const FOCUS = 'border-ring ring-3 ring-ring/50';

type Size = 'sm' | 'default' | 'lg' | 'xl';
const SIZE_KNOB: Knob = {
  id: 'size',
  label: 'size',
  options: ['sm', 'default', 'lg', 'xl'],
  default: 'lg',
};
const STATE_KNOB: Knob = {
  id: 'state',
  label: 'state',
  options: ['rest', 'focus', 'invalid', 'disabled'],
  default: 'rest',
};

/** The old dashboard SelectTrigger: h-9 (sm h-8), rounded-md, px-3, stock 3px focus ring. */
const OldTrigger = ({
  value,
  small = false,
  className,
}: {
  value: string;
  small?: boolean;
  className?: string | undefined;
}): ReactElement => (
  <div
    className={cn(
      'flex w-44 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap',
      small ? 'h-8' : 'h-9',
      className,
    )}
  >
    <span>{value}</span>
    <ChevronDown className='size-4 opacity-50' />
  </div>
);

const NewTrigger = ({
  value,
  size = 'lg',
  className,
  invalid,
  disabled,
}: {
  value: string;
  size?: Size;
  className?: string | undefined;
  invalid?: boolean;
  disabled?: boolean;
}): ReactElement => (
  <Select defaultValue={value} disabled={disabled}>
    <SelectTrigger
      size={size}
      aria-label='Role'
      aria-invalid={invalid || undefined}
      className={cn('w-44', className)}
    >
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {ROLES.map(r => (
        <SelectItem key={r} value={r}>
          {r}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

/** The open list drawn in place with the old Radix classes: rounded-md, p-1, rows py-1.5 (32px). */
const OldList = ({ radius = 'rounded-md' }: { radius?: string }): ReactElement => (
  <div
    className={cn(
      'w-44 overflow-hidden border bg-popover text-popover-foreground shadow-md',
      radius,
    )}
  >
    <div className='p-1'>
      {ROLES.map(r => (
        <div
          key={r}
          className={cn(
            'relative flex w-full items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm',
            r === 'Admin' && 'bg-accent text-accent-foreground',
          )}
        >
          {r}
          {r === 'Editor' && <Check className='absolute right-2 size-4' />}
        </div>
      ))}
    </div>
  </div>
);

/** The open list drawn in place with the package's classes: rounded-md, p-1, rows py-1 (28px). */
const NewList = (): ReactElement => (
  <div className='w-44 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md'>
    <div className='p-1'>
      {ROLES.map(r => (
        <div
          key={r}
          className={cn(
            'relative flex w-full items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm',
            r === 'Admin' && 'bg-accent text-accent-foreground',
          )}
        >
          {r}
          {r === 'Editor' && <Check className='absolute right-2 size-4' />}
        </div>
      ))}
    </div>
  </div>
);

const Stack = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-col gap-1'>{children}</div>
);

export const SELECT_STORY: ComponentStory = {
  id: 'select',
  status: 'migrated',
  summary:
    'Every Select is on the package Select (Base UI), through ui/Select and SelectParts. The usual 36px trigger keeps its height with 8px corners; the list has 28px rows instead of 32px and fits its longest option. The old Radix Select and @radix-ui/react-select are removed (c16fbd24a0, cba0179148).',
  artifact: 'https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1',
  migration: {
    from: 'Radix Select in ui/Select, SelectParts and ui/Select/SelectLegacy',
    wrapper:
      '@/components/ui/Select (logic only: string values, re-pick guard, tracked-trigger analytics)',
    to: '@xyne/ui/components/select',
    removed: ['ui/Select/SelectLegacy.tsx', '@radix-ui/react-select'],
    note: 'Sites keep their imports; only the wrapper changed. The 25 held-back triggers moved in four batches.',
  },
  groups: [
    {
      id: 'trigger-sizes',
      name: 'Trigger',
      category: 'Triggers',
      sites: 89,
      where: [
        '61 files through ui/Select and SelectParts; lg 36px is the usual trigger',
        'sizes by site: sm 28 on DeskMetricsDashboard chart select; default 32 on the old sm and h-8 sites; xl 40 on CredentialFormFields (was 44)',
      ],
      kind: 'look',
      mapping: "<SelectTrigger size='lg' /> (ui/SelectTrigger defaults to lg)",
      what: 'Trigger corners go from 6px to 8px, side padding from 12px to 10px (8px at the chevron). Heights do not change: the usual 36px is size lg (the wrapper default), the old sm and h-8 triggers (32px) are size default, h-7 is sm (28px), and the two 44px credential triggers are xl (40px, the only height that moved). A value or option wider than the trigger ends in an ellipsis instead of clipping. The focus ring is the stock 3px at 50%.',
      why: 'The wrapper defaults to lg so the usual 36px trigger does not move. The package scale is sm 28, default 32, lg 36, xl 40, and every site takes one of those sizes, never an off-ladder height (ruled 23 Dec). Select keeps the stock focus ring; the quiet 2px ring applies to Input and Textarea only.',
      decision: {
        id: 'Package sizes',
        note: 'Each site takes a defined package size; 44px has no package size, so those two triggers are xl (40px). Ruled 23 Dec.',
        state: 'ruled',
      },
      before: <OldTrigger value='Editor' />,
      now: (k: KnobValues) => <NewTrigger value='Editor' size={(k['size'] ?? 'lg') as Size} />,
      knobs: [SIZE_KNOB],
    },
    {
      id: 'trigger-states',
      name: 'Trigger states',
      category: 'Triggers',
      sites: 89,
      kind: 'look',
      mapping: 'aria-invalid, disabled',
      what: 'A Select marked invalid now draws a red border and a 3px red ring; the old trigger had no invalid style. Disabled keeps the 50% fade.',
      why: 'Stock package behaviour. No separate ruling recorded for Select invalid; the stock look was kept.',
      before: <OldTrigger value='Editor' className='opacity-50' />,
      now: (k: KnobValues) => (
        <NewTrigger
          value='Editor'
          invalid={k['state'] === 'invalid'}
          disabled={k['state'] === 'disabled'}
          className={k['state'] === 'focus' ? FOCUS : undefined}
        />
      ),
      knobs: [STATE_KNOB],
    },
    {
      id: 'list',
      name: 'Open list',
      category: 'List',
      sites: 89,
      where: ['every ui/Select and SelectParts list'],
      kind: 'look',
      stage: 'center',
      mapping: '<SelectContent> (package: bg-popover, border, shadow-md, p-1)',
      what: 'Rows drop from 32px to 28px tall (lists come out 10 to 14% shorter) and take rounded-md corners (were rounded-sm); the tick is smaller and darker and the shadow softer. The list keeps its rounded-md border, a 300px cap and scroll arrows, and opens below the trigger as before. It is never narrower than the trigger, grows to fit its longest option up to 24rem, and an option wider than that ends in an ellipsis and never runs under the tick.',
      why: "P6 and the Select wave moved the lists onto the package list. P7 (ruled 18 Dec) kept the list opening below the trigger (alignItemWithTrigger off). P5 kept today's colours: accent on the highlighted row, no selected background. The grow-to-fit width and the ellipsis were ruled 23 Dec (popover 6, option B).",
      decision: {
        id: 'P7',
        note: 'The list opens below the trigger, as today, not over it as in shadcn.',
        state: 'ruled',
      },
      before: (
        <Stack>
          <OldTrigger value='Editor' />
          <OldList />
        </Stack>
      ),
      now: (
        <Stack>
          <NewTrigger value='Editor' />
          <NewList />
        </Stack>
      ),
    },
    {
      id: 'share-selects',
      name: 'Share, SLA and status Selects',
      category: 'List',
      sites: '7 files',
      where: [
        'CanvasShareModal.tsx:774',
        'EntityShareModal.tsx:528',
        'DashboardShareModal.tsx:288',
        'SlaSettings.tsx:452',
        'SetStatusView.tsx:507',
        'UpdateStatusModal.tsx:476',
        'UpdateAssignmentStatusModal.tsx:141',
      ],
      kind: 'look',
      mapping: 'SelectParts (the package list, no site classes)',
      what: 'These Selects were composed straight from Radix with their own rounded-lg border, shadow and z-70 to z-100 classes, through SelectParts now. They draw the package list: corners 8px to 6px, 28px rows, the package shadow.',
      why: 'Ruled 22 Dec: migrate the direct-Radix Selects with no lift, because their dialogs sit at the default z-50 (b5e8d35c6e, 4986dccd5c). The SLA host was reasoned, not shot.',
      decision: {
        id: 'Share Selects',
        note: 'No z lift: their dialogs sit at the default z-50. Ruled 22 Dec.',
        state: 'ruled',
      },
      before: (
        <Stack>
          <OldTrigger value='Editor' />
          <OldList radius='rounded-lg' />
        </Stack>
      ),
      now: (
        <Stack>
          <NewTrigger value='Editor' />
          <NewList />
        </Stack>
      ),
    },
    {
      id: 'former-held',
      name: 'Former held-back Selects (25 triggers)',
      category: 'Triggers',
      sites: 25,
      where: [
        '17 files: AssignmentConfigScreen (4), FlowDecisionConfigPanel (3), CreateFormModal (2), AutomationsList (2), CredentialFormFields (2), BehaviourRows, StructuredOutputDialog, controlPanelShared, InboxTab, DeskMetricsDashboard, AgentPreviewPersonaTab, TranscriptSidePanel, RunsTab and 4 more',
      ],
      kind: 'look',
      mapping:
        "ui/Select (size 'default' or 'sm' where the site set a height; 'xl' on CredentialFormFields)",
      what: 'They moved off the old Radix Select in four batches (5, 8, 10, 2). Trigger heights are unchanged except the two 44px credential triggers (now 40px). Corners go 6px to 8px where the site used the default radius, popups come out about 4px narrower than the old Radix popup, rows about 4px tighter, and a value that does not fit ends in an ellipsis.',
      why: "Ruled 23 Dec (pop8 GO). All 25 triggers carry data-track attributes; analytics ruling A keeps today's data (touch and pen tap on a tracked trigger, a real click on a tracked row; nothing on mouse open, Enter or Space). QA passed each batch (c16fbd24a0).",
      decision: {
        id: 'Select hold',
        note: 'The 25 held triggers moved to the package Select, batch by batch. Ruled 23 Dec.',
        state: 'ruled',
      },
      before: (
        <Stack>
          <OldTrigger value='Editor' />
          <OldList />
        </Stack>
      ),
      now: (
        <Stack>
          <NewTrigger value='Editor' />
          <NewList />
        </Stack>
      ),
    },
  ],
  behaviour: [
    {
      id: 'select-analytics',
      title: 'Tracked Select triggers and rows send the same analytics as before',
      before:
        'Radix let only a touch or pen tap through to the global tracker, and a list row unmounted on pointer-up so its click often never arrived.',
      now: 'The package trigger lets every click through. A tracked trigger sends one event on a touch or pen tap only, a tracked row sends one event per real click, and both opt out of the global tracker with data-track-managed. This covers every tracked Select, the 25 moved ones included. Untracked Selects are left alone.',
      why: "Commit be0d65d30b (ruling A, 23 Dec), so the pickers send today's events instead of a new event on every desktop open.",
      decision: {
        id: 'Analytics A',
        note: "Keep today's data: tracked triggers send only on touch or pen, tracked rows only on a real click. Ruled 23 Dec.",
        state: 'ruled',
      },
    },
    {
      id: 'select-wrapper',
      title: 'ui/Select keeps its Radix-shaped API',
      before: 'ui/Select was Radix Select with string values.',
      now: 'The wrapper keeps the string value API, collects item labels, hands focus to a dialog that an item opens, and defaults the trigger to lg. The six sites hit by dropped props (showArrow, showScrollButtons, position) changed in the same commit.',
      why: 'Commit b55e5c0280: callers should not have to change when the library underneath does.',
    },
    {
      id: 'select-below',
      title: 'The list opens below the trigger',
      before: 'The Radix list opened below the trigger.',
      now: 'Same: alignItemWithTrigger is off in the package. Turning it on gives the shadcn over-the-trigger form.',
      why: 'P7, ruled by the parent on 18 Dec.',
      decision: {
        id: 'P7',
        note: 'The list opens below the trigger, as today, not over it as in shadcn.',
        state: 'ruled',
      },
    },
    {
      id: 'select-escape',
      title: 'Escape and focus inside dialogs',
      before: 'Escape inside a dialog closed the Radix select list first.',
      now: 'A shared guard (ui/overlayGuard.ts) in Dialog and Drawer lets the open popup take the first Escape: Radix popups by their markers, package popups through the package selector. One Escape closes only the Select and a second closes the dialog. Selects whose items open a dialog leave focus in that dialog on close.',
      why: 'Commit 42a53ab115, found by QA; checked again on the Create Form dialog Select after the Radix Select was removed.',
    },
    {
      id: 'select-repick',
      title: 'Picking the selected row again does not call onValueChange',
      before:
        'Radix called onValueChange only when the chosen value differed from the current one.',
      now: 'Base UI also calls it when the already-selected row is picked again. The wrapper skips that call, compared with value when controlled, or with defaultValue and then the last reported value when not. A different row still calls it once with the string.',
      why: 'Commit c16fbd24a0. Without it, picking the current agent model or sort again sent a redundant save.',
    },
    {
      id: 'select-ellipsis',
      title: 'Long values and options end in an ellipsis',
      before: 'A value or option wider than its box was clipped or ran under the tick.',
      now: 'The trigger value and every list row truncate with an ellipsis, text that arrives as several JSX pieces ("Name · Type") is joined into one so the spacing does not widen, and the list grows to its longest option (never narrower than the trigger, at most 24rem).',
      why: 'Commits ae4d9ca2c5 and c16fbd24a0 (23 Dec rulings: popover 6 option B and the truncation ruling). An icon followed by bare text directly inside an item is not handled; no site renders that.',
    },
    {
      id: 'select-legacy-gone',
      title: 'The old Radix Select is gone',
      before:
        'ui/Select/SelectLegacy.tsx held the Radix Select for 25 held-back triggers, and @radix-ui/react-select was a dependency.',
      now: 'Both are removed. Nothing in the dashboard imports @radix-ui/react-select; the Radix select markers stay only in the shared overlay guards.',
      why: 'Commit cba0179148, after the user ruled the cleanup on 27 Dec. Dashboard type check, Select, Popover and overlay tests and a production build all passed on the result.',
    },
  ],
  decisions: DECISIONS,
  tokens: SELECT_TOKENS,
};
