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
    'ui/Select now draws the package Select (Base UI): a 36px trigger with 8px corners, and a list with 28px rows instead of 32px. 25 Selects are held back and still use the old Radix one.',
  artifact: 'https://claude.ai/artifact/GJbJGCxdES94VpZqTbemq1',
  groups: [
    {
      id: 'trigger-sizes',
      name: 'Trigger',
      category: 'Triggers',
      sites: 122,
      where: ['54 files through ui/Select; lg 36px is the usual trigger'],
      kind: 'look',
      mapping: "<SelectTrigger size='lg' /> (ui/SelectTrigger defaults to lg)",
      what: 'Trigger corners go from 6px to 8px, side padding from 12px to 10px (8px at the chevron). The usual 36px height is kept as size lg; the old sm trigger (32px) lands on the package scale (sm is 28px); how each small site was mapped is not recorded here. The focus ring is the stock 3px at 50%.',
      why: 'The wrapper defaults to lg so the usual 36px trigger does not move. The package scale is sm 28, default 32, lg 36, xl 40 (Select scope ruling). Select keeps the stock focus ring; the quiet 2px ring applies to Input and Textarea only.',
      before: <OldTrigger value='Editor' />,
      now: (k: KnobValues) => <NewTrigger value='Editor' size={(k['size'] ?? 'lg') as Size} />,
      knobs: [SIZE_KNOB],
    },
    {
      id: 'trigger-states',
      name: 'Trigger states',
      category: 'Triggers',
      sites: 122,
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
      sites: 122,
      where: ['every ui/Select list'],
      kind: 'look',
      stage: 'center',
      mapping: '<SelectContent> (package: bg-popover, border, shadow-md, p-1)',
      what: 'Rows drop from 32px to 28px tall and take rounded-md corners (were rounded-sm). The list keeps its rounded-md border and shadow, a 300px cap and scroll arrows. It opens below the trigger as before.',
      why: "P6 and the Select wave moved the lists onto the package list. P7 (ruled by the parent, 18 Dec) kept the list opening below the trigger (alignItemWithTrigger off). P5 kept today's colours: accent on the highlighted row, no selected background.",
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
      name: 'Share and SLA Selects',
      category: 'List',
      sites: 5,
      where: [
        'CanvasShareModal.tsx (2)',
        'EntityShareModal.tsx:528',
        'DashboardShareModal.tsx:297',
        'SlaSettings.tsx:466',
      ],
      kind: 'look',
      mapping: 'SelectParts (the package list, no site classes)',
      what: 'These five were composed straight from Radix with their own rounded-lg border, shadow and z-70 to z-100 classes. They now draw the package list: corners 8px to 6px, 28px rows, the package shadow.',
      why: 'Parent ruling (22 Dec): migrate the four direct-Radix Selects now, with no lift, because their dialogs sit at the default z-50. The SLA host was reasoned, not shot.',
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
      id: 'held-back',
      name: 'Held-back Selects (SelectLegacy)',
      category: 'Not migrated',
      sites: 25,
      where: [
        '17 files: AssignmentConfigScreen (4), FlowDecisionConfigPanel (3), CreateFormModal (2), AutomationsList (2), CredentialFormFields (2) and 12 more',
      ],
      kind: 'undecided',
      mapping: 'ui/Select/SelectLegacy (the old Radix Select, unchanged)',
      what: 'Not migrated, awaiting the user. They still draw the old Radix trigger and list, so nothing changed for them.',
      why: 'Held for analytics: all 25 triggers carry data-track attributes and moving them is also a visual change across 17 files. Plan: pilot the five low-attribute files first, then the rest.',
      decision: {
        id: 'Select hold',
        note: "Whether and when the 25 SelectLegacy triggers move to the package Select is the user's call.",
        state: 'open',
      },
      before: (
        <Stack>
          <OldTrigger value='Editor' />
          <OldList />
        </Stack>
      ),
      now: (
        <Stack>
          <OldTrigger value='Editor' />
          <OldList />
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
      now: 'The package trigger lets every click through. A tracked trigger sends one event on a touch or pen tap only, a tracked row sends one event per real click, and both opt out of the global tracker with data-track-managed. Untracked Selects are left alone.',
      why: "Commit be0d65d30b, so the share-modal role picker, set-status expiry picker and SDLC wiki scope row send today's events instead of a new event on every desktop open.",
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
      now: 'A shared guard (ui/overlayGuard.ts) in Dialog and Drawer keeps Radix popups taking the first Escape. Selects whose items open a dialog leave focus in that dialog on close.',
      why: 'Commit 42a53ab115, found by QA.',
    },
  ],
  decisions: DECISIONS,
  tokens: SELECT_TOKENS,
};
