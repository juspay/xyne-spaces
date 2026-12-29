import type { ReactElement, ReactNode } from 'react';
import { Label } from '@xyne/ui/components/label';
import { Switch } from '@xyne/ui/components/switch';
import { ToggleGlyph } from '@/components/BarCustomize/ToggleGlyph';
import { cn } from '@/utils/classNames';
import { SWITCH_TOKENS } from '../playgrounds/SwitchPlayground';
import type { ComponentStory, DecisionRef, KnobValues, StoryGroup } from './types';

// Current to HEAD a1fb4079d3. "Before" is main's exact look; "Now" is what the sites draw at HEAD.
const ARTIFACT = 'https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn';

const D_STOCK: DecisionRef = {
  id: 'V1-size-off',
  note: 'Ruled: stock size (default 32x18.4, sm 24x14, sm only where a site is that small) and stock off colour (input). Focus, thumb, hit area and motion are stock.',
  state: 'ruled',
};
const D_ON: DecisionRef = {
  id: 'V1-on',
  note: 'Ruled: coral (primary) is the on colour everywhere. The Figma foreground/80 option was not taken.',
  state: 'ruled',
};
const D_DESK: DecisionRef = {
  id: 'desk-look',
  note: 'Ruled 22 Dec: Desk switches take the package look (coral on, stock grey off). variant="desk" is still accepted and draws nothing.',
  state: 'ruled',
};
const D_D3: DecisionRef = {
  id: 'D3',
  note: 'Ruled 22 Dec: keep switches wherever they are. The 55 form switches stay switches, nothing moves to Checkbox, and the hand-over list is cancelled.',
  state: 'ruled',
};
const D_D4: DecisionRef = {
  id: 'D4',
  note: 'Ruled 22 Dec: keep filters and menu options as switches. A later UI decision, revisited when needed (10 filters and 6 menu rows).',
  state: 'ruled',
};
const D_ROWS: DecisionRef = {
  id: 'switch-rows',
  note: 'Ruled 23 Dec: the 3 clickable switch rows keep the ToggleGlyph picture now (A). When the Label work starts, move them to a real Switch inside the row with the row as its label (D).',
  state: 'ruled',
};
const D_ANALYTICS: DecisionRef = {
  id: 'analytics',
  note: 'Ruled: the new switch sends exactly today’s event: SWITCH / name / { toChecked }.',
  state: 'ruled',
};

const Row = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex items-center gap-4'>{children}</div>
);

const Drawn = ({
  track,
  thumb,
  label,
}: {
  track: string;
  thumb: string;
  label?: string | undefined;
}): ReactElement => (
  <span className='flex items-center gap-2'>
    <span className={track}>
      <span className={thumb} />
    </span>
    {label && <span className='text-sm text-foreground'>{label}</span>}
  </span>
);

// main's default ui/Switch: a 36x20 button with a 14px thumb.
const OLD_TRACK = 'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-[3px]';
const OLD_THUMB = 'inline-block h-3.5 w-3.5 rounded-full bg-background shadow-xs';
const OldDefault = ({ on, label }: { on: boolean; label?: string | undefined }): ReactElement => (
  <Drawn
    label={label}
    track={cn(OLD_TRACK, on ? 'bg-primary' : 'bg-muted')}
    thumb={cn(OLD_THUMB, on ? 'translate-x-4' : 'translate-x-0')}
  />
);

// main's agent-behaviour / skill switch: 36x20, foreground on, border off.
const OldInk = ({ on }: { on: boolean }): ReactElement => (
  <Drawn
    track={cn(
      'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full',
      on ? 'bg-foreground' : 'bg-border',
    )}
    thumb={cn(
      'inline-block size-4 rounded-full bg-background shadow-xs',
      on ? 'translate-x-[18px]' : 'translate-x-0.5',
    )}
  />
);

const sizeOf = (k: KnobValues): 'default' | 'sm' => (k['size'] === 'sm' ? 'sm' : 'default');

const sizeKnob = {
  id: 'size',
  label: 'Size',
  options: ['default', 'sm'],
  default: 'default',
} as const;

const groups: readonly StoryGroup[] = [
  {
    id: 'default',
    name: 'ui/Switch, default',
    category: 'Wrapper',
    sites: 80,
    where: ['Preferences.tsx:459', 'TicketReportsScreen.tsx:688', 'BoardTicketFormConfig.tsx:63'],
    before: (
      <Row>
        <OldDefault on label='Email me' />
        <OldDefault on={false} />
      </Row>
    ),
    now: (k): ReactElement => (
      <Row>
        <Label className='gap-3 font-normal'>
          <Switch defaultChecked size={sizeOf(k)} />
          Email me
        </Label>
        <Switch size={sizeOf(k)} aria-label='off' />
      </Row>
    ),
    knobs: [sizeKnob],
    kind: 'look',
    mapping: '<Switch checked onCheckedChange label /> (the wrapper draws @xyne/ui Switch)',
    what: 'The switch is 32x18.4 instead of 36x20 with a 16px thumb (was 14px). Off is the input grey with a 1px border (was the muted fill). On stays coral. Keyboard focus is a neutral grey ring, not a coral one.',
    why: 'Wrapper rebuilt on the package Switch (commit 062b3dfe2d): every call site picks up the stock look with no edit. The size and off colour are ruled as the stock ones.',
    decision: D_STOCK,
  },
  {
    id: 'desk',
    name: 'ui/Switch, desk variant',
    category: 'Wrapper',
    sites: 15,
    where: [
      'InboxTab.tsx:603',
      'AIFeaturesTab.tsx:194',
      'TelephonyTab.tsx:291',
      'MetricsTab.tsx:166',
    ],
    before: (
      <Row>
        <Drawn
          track='relative inline-flex h-[18px] w-[28px] shrink-0 items-center rounded-full bg-desk-accent p-0.5'
          thumb='inline-block h-[14px] w-[14px] translate-x-[10px] rounded-full bg-background shadow-xs'
        />
        <Drawn
          track='relative inline-flex h-[18px] w-[28px] shrink-0 items-center rounded-full bg-desk-switch-off p-0.5'
          thumb='inline-block h-[14px] w-[14px] translate-x-0 rounded-full bg-background shadow-xs'
        />
      </Row>
    ),
    now: (
      <Row>
        <Switch defaultChecked aria-label='desk on' />
        <Switch aria-label='desk off' />
      </Row>
    ),
    kind: 'look',
    mapping: "variant='desk' is still accepted and draws nothing",
    what: 'The desk blue and desk grey are gone: desk switches are 32x18.4 like every other switch, coral on and input grey off (were 28x18, desk blue on and desk grey off).',
    why: 'Commit 062b3dfe2d gave the default and the old desk variant one size; the Desk look was ruled on 22 Dec to be the package look. The wrapper keeps variant so no call site changed.',
    decision: D_DESK,
  },
  {
    id: 'radix',
    name: 'Radix switches (notifications, activity)',
    category: 'Moved off hand-built',
    sites: 6,
    where: [
      'NotificationsTab.tsx:126 (4)',
      'ActivityListView.tsx:981 Unread (sm)',
      'ActivityListView.tsx:1149 Actionable',
    ],
    before: (
      <Row>
        <Drawn
          track='relative inline-flex h-5 w-9 items-center rounded-full bg-primary'
          thumb='block h-4 w-4 translate-x-4 rounded-full bg-background shadow-xs'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 items-center rounded-full bg-muted'
          thumb='block h-4 w-4 translate-x-0.5 rounded-full bg-background shadow-xs'
        />
        <Drawn
          label='Unread'
          track='relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full bg-sidebar-border'
          thumb='block size-2.5 translate-x-0.5 rounded-full bg-white shadow-xs'
        />
      </Row>
    ),
    now: (
      <Row>
        <Switch defaultChecked aria-label='notifications on' />
        <Switch aria-label='notifications off' />
        <Label className='gap-2 font-normal'>
          <Switch size='sm' aria-label='Unread' />
          Unread
        </Label>
      </Row>
    ),
    kind: 'look',
    mapping: 'ui/Switch (size sm for Unread)',
    what: 'Notifications and Actionable go from 36x20 to 32x18.4; Unread stays 24x14. The off track takes the input grey (was muted, or sidebar-border for the two activity ones). The @radix-ui/react-switch dependency is gone.',
    why: 'Batch 2 (commit aba6f85804). Unread and Actionable stay switches (D4 ruled 22 Dec: keep filters as switches). Events were checked identical before and after.',
    decision: D_STOCK,
  },
  {
    id: 'behaviour-rows',
    name: 'Hand-built: agent behaviour, memory, skill',
    category: 'Moved off hand-built',
    sites: 23,
    where: [
      'BehaviourRows.tsx:63 (BehaviourToggle)',
      'AgentBehaviourTabV2.tsx (16 uses)',
      'ActingOnItsOwn.tsx (5 uses)',
      'MemoryManageDialog.tsx:220',
      'ClawSkillDetailV2.tsx:81',
    ],
    before: (
      <Row>
        <OldInk on />
        <OldInk on={false} />
      </Row>
    ),
    now: (
      <Row>
        <Switch defaultChecked aria-label='on' />
        <Switch aria-label='off' />
      </Row>
    ),
    kind: 'look',
    mapping:
      'BehaviourToggle is a logic-only wrapper over ui/Switch; the skill switch uses ui/Switch directly',
    what: 'On goes from near-black (ink) to coral; the track is 32x18.4 instead of 36x20; off is the input grey with a border (was the border grey). Behaviour rows keep their read-only On / Off text.',
    why: 'Batch 3 (commit abaef2e625): hand-built buttons moved onto ui/Switch and took the stock look; coral on is ruled everywhere. Each keeps its own event name and the Claw Agents category.',
    decision: D_ON,
  },
  {
    id: 'share',
    name: 'Dashboard share, 48x24 green',
    category: 'Moved off hand-built',
    sites: 1,
    where: ['DashboardShareModal.tsx:178'],
    before: (
      <Drawn
        track='relative h-6 w-12 rounded-full bg-green-500'
        thumb='absolute top-1 left-7 h-4 w-4 rounded-full bg-background shadow'
      />
    ),
    now: <Switch defaultChecked aria-label='share' />,
    kind: 'look',
    mapping: '<Switch />',
    what: 'The large green 48x24 switch is now the standard 32x18.4 coral switch.',
    why: 'Batch 3 (commit abaef2e625): coral on is ruled everywhere and the stock size applies; the green was a one-off.',
    decision: D_ON,
  },
  {
    id: 'sla',
    name: 'SLA priorities (board blue)',
    category: 'Moved off hand-built',
    sites: 1,
    where: ['SlaSettings.tsx:247 (one switch per priority, 4 shown)'],
    before: (
      <Row>
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent bg-[#6276be]'
          thumb='pointer-events-none inline-block h-4 w-4 translate-x-4 rounded-full bg-background shadow-xs'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent bg-secondary'
          thumb='pointer-events-none inline-block h-4 w-4 translate-x-0 rounded-full bg-background shadow-xs'
        />
      </Row>
    ),
    now: (
      <Row>
        <Switch defaultChecked aria-label='SLA on' />
        <Switch aria-label='SLA off' />
      </Row>
    ),
    kind: 'look',
    mapping: '<Switch trackMetadata={{ priority }} /> with the same category and name',
    what: 'The blue (#6276be) on track is coral and the track is 32x18.4 instead of 36x20; off is the input grey (was secondary).',
    why: 'Batch 3 (commit abaef2e625): coral on is ruled everywhere. The event keeps its priority payload and its PostHog attribute.',
    decision: D_ON,
  },
  {
    id: 'filters',
    name: 'Filters and view options (kept as switches)',
    category: 'Left for later',
    sites: 16,
    where: [
      'TicketReportsScreen.tsx:688',
      'UserSubmenu.tsx:360',
      'AddThreadToCanvasDialog.tsx:233',
      'ActivityListView.tsx:981, 1149',
    ],
    before: (
      <Row>
        <OldDefault on label='Include archived tickets' />
        <OldDefault on={false} label='Exclude selected' />
      </Row>
    ),
    now: (
      <Row>
        <Label className='gap-3 font-normal'>
          <Switch defaultChecked />
          Include archived tickets
        </Label>
        <Label className='gap-3 font-normal'>
          <Switch />
          Exclude selected
        </Label>
      </Row>
    ),
    kind: 'look',
    later: true,
    mapping: 'Stay <Switch />; no Toggle or menu check item',
    what: 'These are ordinary ui/Switch sites (10 filters and 6 menu rows, counted in the groups above) and look like any switch: 32x18.4, coral on, input grey off.',
    why: 'D4 was ruled 22 Dec: keep filters and menu options as switches. Whether a filter should be a Toggle or a menu check item is a later UI decision, revisited when needed.',
    decision: D_D4,
  },
  {
    id: 'row-glyph',
    name: 'Row is the control (switch picture)',
    category: 'Left for later',
    sites: 3,
    where: ['BarAddMenu.tsx:125', 'AppPickerDialog.tsx:196', 'DetailSection.tsx:47 (Exact time)'],
    before: (
      <Row>
        <span className='flex w-48 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-foreground'>
          Calendar
          <span className='ml-auto'>
            <OldDefault on />
          </span>
        </span>
        <span className='flex items-center gap-2 text-sm text-foreground'>
          Exact time
          <span className='relative h-4 w-7 shrink-0 rounded-full bg-foreground'>
            <span className='absolute top-0.5 left-[14px] h-3 w-3 rounded-full bg-background' />
          </span>
        </span>
      </Row>
    ),
    now: (
      <Row>
        <span className='flex w-48 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-foreground'>
          Calendar
          <span className='ml-auto'>
            <ToggleGlyph checked />
          </span>
        </span>
        <span className='flex items-center gap-2 text-sm text-foreground'>
          Exact time
          <ToggleGlyph checked size='sm' />
        </span>
      </Row>
    ),
    kind: 'look',
    later: true,
    mapping: '<ToggleGlyph checked size /> copies the package classes (ruled: A now, D later)',
    what: 'The picture inside the row matches the package Switch: Add menu and app picker go from 36x20 to 32x18.4; Exact time goes from a 28x16 ink switch to a 24x14 coral one. The rows stay the controls with their own events.',
    why: 'A real Switch would nest a switch inside a button, so ToggleGlyph copies the package classes (commit abaef2e625) and must be changed by hand if the package look changes. Later, with the Label work, the rows become labels around a real Switch (option D).',
    decision: D_ROWS,
  },
  {
    id: 'board-blue',
    name: 'Hand-built board and form switches',
    category: 'Left for later',
    sites: 12,
    where: [
      'BoardEditScreen.tsx:1867, 1910, 1955',
      'CustomField.tsx:486, 682, 717',
      'ConditionBuilder.tsx:504',
      'NonLinearTransitionEditor.tsx:922, 960',
      'FormFieldEditor.tsx:249',
      'BoardStageConfigScreen.tsx:144 (helper, used 3 times)',
      'CanvasParticipantsTray.tsx:131 (not rendered)',
    ],
    before: (
      <Row>
        <Drawn
          label='Required'
          track='relative h-[18px] w-[28px] shrink-0 rounded-full bg-[#6276BE]'
          thumb='absolute top-[3px] left-[3px] h-[12px] w-[12px] translate-x-[10px] rounded-full bg-background'
        />
        <Drawn
          track='relative h-3.5 w-6 shrink-0 rounded-full bg-gray-600'
          thumb='absolute top-[2px] left-[2px] h-[10px] w-[10px] rounded-full bg-background'
        />
        <Drawn
          track='relative h-4 w-8 shrink-0 rounded-full bg-[#6276be]'
          thumb='absolute top-0.5 h-3 w-3 translate-x-4 rounded-full bg-white shadow-sm'
        />
      </Row>
    ),
    now: (
      <Row>
        <Drawn
          label='Required'
          track='relative h-[18px] w-[28px] shrink-0 rounded-full bg-[#6276BE]'
          thumb='absolute top-[3px] left-[3px] h-[12px] w-[12px] translate-x-[10px] rounded-full bg-background'
        />
        <Drawn
          track='relative h-3.5 w-6 shrink-0 rounded-full bg-gray-600'
          thumb='absolute top-[2px] left-[2px] h-[10px] w-[10px] rounded-full bg-background'
        />
        <Drawn
          track='relative h-4 w-8 shrink-0 rounded-full bg-[#6276be]'
          thumb='absolute top-0.5 h-3 w-3 translate-x-4 rounded-full bg-white shadow-sm'
        />
      </Row>
    ),
    kind: 'none',
    later: true,
    mapping: 'Unchanged: still hand-built buttons (aria-pressed or role=switch)',
    what: 'Nothing changed: the board, field and form switches are still hand-built, in their own sizes (28x18, 24x14, 32x16, 36x20) with the desk blue on. They did not move onto ui/Switch in the three batches.',
    why: 'D3 was ruled 22 Dec: keep switches wherever they are, so none becomes a Checkbox. Moving them onto ui/Switch is a separate later step; it would change their look to the coral 32x18.4 switch.',
    decision: D_D3,
  },
  {
    id: 'switch-like',
    name: 'Switch-like controls that are not switches',
    category: 'Unchanged',
    sites: 3,
    where: [
      'ComposerControls.tsx:136 (Fast mode pill)',
      'ComposerControls.tsx:159 (MenuSwitch, used at 612 and 632)',
    ],
    before: (
      <Row>
        <span className='inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary px-2.5 text-sm font-medium text-status-pending'>
          Fast
        </span>
        <span className='inline-flex h-[18px] w-8 shrink-0 items-center rounded-full bg-foreground/80 p-0.5'>
          <span className='size-3.5 translate-x-3.5 rounded-full bg-background shadow-xs' />
        </span>
      </Row>
    ),
    now: (
      <Row>
        <span className='inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary px-2.5 text-sm font-medium text-status-pending'>
          Fast
        </span>
        <span className='inline-flex h-[18px] w-8 shrink-0 items-center rounded-full bg-foreground/80 p-0.5'>
          <span className='size-3.5 translate-x-3.5 rounded-full bg-background shadow-xs' />
        </span>
      </Row>
    ),
    kind: 'none',
    mapping: 'Unchanged',
    what: 'Nothing changed. Fast mode is a pill button and the composer menu rows draw their own small switch picture; neither is a switch component.',
    why: 'The Switch plan treats these as toggles and menu items, not switches (the plan’s semantics note); D4 (22 Dec) keeps them as they are.',
    decision: D_D4,
  },
];

export const SWITCH_STORY: ComponentStory = {
  id: 'switch',
  status: 'migrated',
  summary:
    'ui/Switch is a logic-only wrapper over the package Switch: 105 call sites in 49 files share one look, and the Radix and hand-built switches in notifications, activity, agent behaviour, skill, share and SLA moved onto it with the same analytics events. About a dozen hand-built board and form switches and the 3 clickable switch rows are left for later.',
  artifact: ARTIFACT,
  groups,
  migration: {
    from: 'ui/Switch as a hand-built 36x20 button, plus Radix switches and hand-built switch buttons in agent behaviour, skill, share and SLA',
    wrapper:
      '@/components/ui/Switch, logic only: analytics event, label, id and trackMetadata; variant="desk" is accepted and draws nothing',
    to: '@xyne/ui/components/switch',
    removed: [
      '@radix-ui/react-switch (dashboard dependency; the lock keeps the package because radix-ui needs it)',
      'The hand-built button, track and thumb inside ui/Switch',
      'The per-site switch classes in NotificationsTab, ActivityListView, BehaviourRows, ClawSkillDetailV2, DashboardShareModal and SlaSettings',
      'ToggleGlyph’s copy of the old 36x20 look (it now mirrors the package Switch)',
    ],
    note: 'Commits 062b3dfe2d, aba6f85804, abaef2e625. Left for later: the hand-built board and form switches, and the 3 switch rows (ToggleGlyph).',
  },
  behaviour: [
    {
      id: 'analytics',
      title: 'Analytics are reported by the wrapper',
      before:
        'The tracker read data-track-* off the old button: one SWITCH / name / { toChecked } event per click, Space or Enter.',
      now: 'The wrapper reports the event from its change handler with the same category, name, label and payload. The package switch is a span with a hidden checkbox; the wrapper marks both data-track-managed so the tracker adds no second event, and a caller’s data-track-* props are used, never forwarded.',
      why: 'Measured 15 Dec: with the package Switch alone, label clicks and keyboard toggles sent no event, and a tracked parent got two. Reporting from the change handler keeps one event per toggle. QA compared events before and after on several screens (99 of 99 identical for the batch 3 sites).',
      decision: D_ANALYTICS,
    },
    {
      id: 'track-metadata',
      title: 'New trackMetadata prop',
      before:
        'The payload was always { toChecked }; a data-track-metadata from the caller was never honoured.',
      now: 'Left out: { toChecked }. An object is sent exactly as given. null sends no payload.',
      why: 'Nine sites never sent a payload and SLA sends { priority }; the prop lets them keep their events exactly.',
    },
    {
      id: 'markup',
      title: 'Markup and focus',
      before: 'A button role=switch with aria-checked and an on-button coral focus ring.',
      now: 'A span role=switch with a hidden checkbox; the id goes to the hidden input; focus draws the neutral grey ring.',
      why: 'That is how the package Switch (Base UI) is built. The change to a neutral focus ring is the same as the other package components.',
    },
    {
      id: 'radix-dep',
      title: '@radix-ui/react-switch removed',
      before: 'The notification and activity switches used the Radix Switch.',
      now: 'They use ui/Switch; the dependency is dropped from the dashboard (the lock keeps it because radix-ui needs it).',
      why: 'Batch 2 (commit aba6f85804).',
    },
  ],
  decisions: [
    {
      title: 'On colour',
      state: 'ruled',
      picked: 'Coral (primary) everywhere',
      detail: 'Applied in the migration. Switching it is one class in the package.',
      options: [
        {
          label: 'Coral (primary) everywhere',
          preview: <Switch defaultChecked aria-label='primary' />,
        },
        {
          label: 'foreground/80, as in Figma',
          preview: (
            <Switch defaultChecked className='data-checked:bg-foreground/80' aria-label='fg' />
          ),
          note: 'Not taken.',
        },
      ],
    },
    {
      title: 'Size and off colour',
      state: 'ruled',
      picked: 'Stock default and sm, stock input off',
      detail:
        'sm (24x14) only where a site is that small (Activity Unread). Focus, thumb, hit area and motion are stock.',
      options: [
        {
          label: 'Stock default and sm, stock input off',
          preview: (
            <>
              <Switch defaultChecked aria-label='default' />
              <Switch defaultChecked size='sm' aria-label='sm' />
              <Switch aria-label='off' />
            </>
          ),
        },
        { label: 'Keep 36x20 with a package edit', note: 'Not built.' },
      ],
    },
    {
      title: 'Desk look',
      state: 'ruled',
      picked: 'Package look',
      detail: 'Ruled 22 Dec. variant="desk" is still accepted and draws nothing.',
      options: [
        { label: 'Package look', preview: <Switch defaultChecked aria-label='desk' /> },
        {
          label: 'Desk blue 28x18',
          preview: (
            <Switch
              defaultChecked
              className='data-checked:bg-desk-accent data-unchecked:bg-desk-switch-off'
              aria-label='desk blue'
            />
          ),
          note: 'Not taken.',
        },
      ],
    },
    {
      title: 'D3 · May a switch wait for Save?',
      state: 'ruled',
      picked: 'Every switch stays a Switch',
      detail: 'Ruled 22 Dec: the 55 form switches stay switches; the hand-over list is cancelled.',
      options: [
        { label: 'Every switch stays a Switch' },
        {
          label: 'Split: dialogs and forms become Checkbox',
          note: 'Not taken.',
        },
      ],
    },
    {
      title: 'D4 · Filters and view options',
      state: 'ruled',
      picked: 'Leave as Switch',
      detail:
        'Ruled 22 Dec: a later UI decision, revisited when needed (10 filters and 6 menu rows).',
      options: [
        { label: 'Leave as Switch' },
        { label: 'Toggle or menu check items', note: 'Not taken.' },
      ],
    },
    {
      title: 'H3 · Instant checkboxes',
      state: 'ruled',
      picked: 'Stay checkboxes',
      detail:
        'Ruled 22 Dec: the Xyne AI sidebar skill toggle, the Desk metrics include-active filter and the two SDLC Show archived boxes stay checkboxes.',
      options: [{ label: 'Stay checkboxes' }, { label: 'Become switches', note: 'Not taken.' }],
    },
    {
      title: 'Switch rows',
      state: 'ruled',
      picked: 'ToggleGlyph now (A); a real Switch in the row later (D)',
      detail:
        'Ruled 23 Dec: the Add menu, app picker and Exact time rows keep ToggleGlyph. When the Label work starts, the row becomes a label around a real Switch.',
      options: [
        {
          label: 'ToggleGlyph now (A)',
          preview: (
            <>
              <ToggleGlyph checked />
              <ToggleGlyph checked={false} />
            </>
          ),
        },
        {
          label: 'Real Switch in a label row, later (D)',
          preview: (
            <Label className='gap-3 font-normal'>
              <Switch defaultChecked />
              Calendar
            </Label>
          ),
        },
      ],
    },
    {
      title: 'Analytics shape',
      state: 'ruled',
      picked: 'Track in onCheckedChange',
      detail: 'The new switch sends exactly today’s event.',
      options: [
        { label: 'Track in onCheckedChange: SWITCH / name / { toChecked }' },
        {
          label: 'data-track-* on the hidden input: SELECTION_CHANGE { checked }',
          note: 'Not taken.',
        },
      ],
    },
  ],
  tokens: SWITCH_TOKENS,
};
