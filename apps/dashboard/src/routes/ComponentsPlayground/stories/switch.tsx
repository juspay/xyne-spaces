import type { ReactElement, ReactNode } from 'react';
import { Checkbox } from '@xyne/ui/components/checkbox';
import { Label } from '@xyne/ui/components/label';
import { Switch } from '@xyne/ui/components/switch';
import { Toggle } from '@xyne/ui/components/toggle';
import { ToggleGlyph } from '@/components/BarCustomize/ToggleGlyph';
import { cn } from '@/utils/classNames';
import { SWITCH_TOKENS } from '../playgrounds/SwitchPlayground';
import type { ComponentStory, DecisionRef, KnobValues, StoryGroup } from './types';

const ARTIFACT = 'https://claude.ai/artifact/TVgi9VfQmssvfo2Mh5whEn';

const D_STOCK: DecisionRef = {
  id: 'V1-size-off',
  note: 'Stock size (32x18.4, sm 24x14) and stock off colour (input). Applied in the migration commits; the plan recommended it.',
  state: 'ruled',
};
const D_ON: DecisionRef = {
  id: 'V1-on',
  note: 'On colour: the plan made no recommendation; every switch now takes the package primary (coral). No ruling recorded.',
  state: 'open',
};
const D_D3: DecisionRef = {
  id: 'D3',
  note: 'May a switch wait for Save? The plan splits dialogs and forms to Checkbox, Save-bar pages stay Switch. Listed as the user’s to decide.',
  state: 'open',
};
const D_D4: DecisionRef = {
  id: 'D4',
  note: 'Filters and view options are never switches: Toggle or menu check items. Recommended, open.',
  state: 'open',
};
const D_ANALYTICS: DecisionRef = {
  id: 'analytics',
  note: 'Track in onCheckedChange: SWITCH / name / { toChecked }, the same event as before.',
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

// The old default ui/Switch: a 36x20 button with a 14px thumb.
const OLD_TRACK = 'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-[3px]';
const OLD_THUMB = 'inline-block h-3.5 w-3.5 rounded-full bg-background shadow-xs';
const OldDefault = ({ on, label }: { on: boolean; label?: string | undefined }): ReactElement => (
  <Drawn
    label={label}
    track={cn(OLD_TRACK, on ? 'bg-primary' : 'bg-muted')}
    thumb={cn(OLD_THUMB, on ? 'translate-x-4' : 'translate-x-0')}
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
    sites: 79,
    where: ['Preferences:462', 'TicketReportsScreen:686', 'BoardTicketFormConfig:63'],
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
    what: 'The switch is 32x18 instead of 36x20 with a 16px thumb (was 14px). Off is the input grey with a 1px border (was the muted fill). On stays coral. Keyboard focus is a neutral grey ring, not a coral one.',
    why: 'Wrapper rebuilt on the package Switch (commit 062b3dfe2d): every call site picks up the stock look with no edit. The size and off colour follow the V1 recommendation.',
    decision: D_STOCK,
  },
  {
    id: 'desk',
    name: 'ui/Switch, desk variant',
    category: 'Wrapper',
    sites: 15,
    where: ['Desk settings tabs, e.g. InboxTab:859', 'AIFeaturesTab:631', 'TelephonyTab:294'],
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
    what: 'The desk blue and desk grey are gone: desk switches look like every other switch (coral on, input grey off).',
    why: 'Commit 062b3dfe2d: "one size for the default and the old desk variant"; the wrapper keeps variant so no call site changed. No separate ruling on dropping the desk blue is recorded.',
    decision: D_ON,
  },
  {
    id: 'radix',
    name: 'Radix switches (notifications, activity)',
    category: 'Hand-built',
    sites: 6,
    where: [
      'NotificationsTab:102 (4)',
      'ActivityListView:980 Unread',
      'ActivityListView:1159 Actionable',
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
    what: 'Notifications and Actionable go from 36x20 to 32x18.4; Unread stays 24x14. The off track takes the input grey. The @radix-ui/react-switch dependency is gone.',
    why: 'Batch 2 (commit aba6f85804). The earlier plan to turn Unread into a Toggle (D4) was not applied: it stayed a switch. Events were checked identical before and after.',
    decision: D_STOCK,
  },
  {
    id: 'behaviour-rows',
    name: 'Hand-built: agent behaviour, memory, skill',
    category: 'Hand-built',
    sites: 20,
    where: ['BehaviourRows:43 (18 rows)', 'ClawSkillDetailV2:78', 'MemoryManageDialog'],
    before: (
      <Row>
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-foreground'
          thumb='inline-block size-4 translate-x-[18px] rounded-full bg-background shadow-xs'
        />
        <Drawn
          track='relative inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-border'
          thumb='inline-block size-4 translate-x-0.5 rounded-full bg-background shadow-xs'
        />
      </Row>
    ),
    now: (
      <Row>
        <Switch defaultChecked aria-label='on' />
        <Switch aria-label='off' />
      </Row>
    ),
    kind: 'look',
    mapping: '<Switch /> from ui/Switch',
    what: 'On goes from near-black (ink) to coral; the track is 32x18.4 instead of 36x20; off is the input grey with a border. Behaviour rows keep their read-only On / Off text.',
    why: 'Batch 3 (commit abaef2e625): hand-built buttons moved onto ui/Switch and took the stock look. Foreground-on (the Figma colour) was an open V1 option and was not applied.',
    decision: D_ON,
  },
  {
    id: 'share',
    name: 'Dashboard share, 48x24 green',
    category: 'Hand-built',
    sites: 1,
    where: ['DashboardShareModal:177'],
    before: (
      <Drawn
        track='relative h-6 w-12 rounded-full bg-green-500'
        thumb='absolute top-1 left-7 h-4 w-4 rounded-full bg-background shadow'
      />
    ),
    now: <Switch defaultChecked aria-label='share' />,
    kind: 'look',
    mapping: '<Switch />',
    what: 'The large green switch is now the standard 32x18.4 coral switch.',
    why: 'Batch 3 (commit abaef2e625). The plan gave no size or colour for this one and no ruling is recorded; it took the stock look.',
  },
  {
    id: 'row-glyph',
    name: 'Row is the control (switch picture)',
    category: 'Row pictures',
    sites: 4,
    where: ['BarAddMenu:102', 'AppPickerDialog:165', 'DetailSection:47 (Exact time)'],
    before: (
      <Row>
        <span className='flex w-48 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-foreground'>
          Calendar
          <span className='ml-auto'>
            <OldDefault on />
          </span>
        </span>
        <Drawn
          label='Exact time'
          track='relative h-4 w-7 shrink-0 rounded-full bg-foreground'
          thumb='absolute top-0.5 left-[14px] h-3 w-3 rounded-full bg-background'
        />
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
    mapping: '<ToggleGlyph checked size /> copies the package classes',
    what: 'The picture inside the row matches the package Switch in the default and small sizes (coral on, input grey off). The rows stay the controls with their own events.',
    why: 'A real Switch would nest a switch inside a button, so ToggleGlyph copies the package classes (commit abaef2e625). Change it by hand if the package look changes.',
    decision: D_STOCK,
  },
  {
    id: 'board-blue',
    name: 'Hand-built desk blue (board config)',
    category: 'Waiting on a decision',
    sites: 18,
    where: ['BoardEditScreen:1860', 'CustomField:678', 'ConditionBuilder:500'],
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
      </Row>
    ),
    now: (
      <Row>
        <Label className='font-normal'>
          <Checkbox defaultChecked />
          Required
        </Label>
        <Checkbox aria-label='branch field' />
      </Row>
    ),
    kind: 'undecided',
    mapping: 'D3 group A: <Checkbox />; the SLA priority switches moved to ui/Switch',
    what: 'The plan turns dialog and form options into Checkboxes. This look is the planned one, not applied here: the SLA priority switches did move to ui/Switch, the rest wait on D3.',
    why: 'D3 is listed as open on the Switch plan, while the Checkbox plan treats it as settled. See the Checkbox page.',
    decision: D_D3,
  },
  {
    id: 'filters',
    name: 'Switch-like filters and view options',
    category: 'Waiting on a decision',
    sites: 16,
    where: ['Fast mode pill (ComposerControls:136)', 'Show archived', 'DeskMetrics filter'],
    before: (
      <Row>
        <span className='inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary px-2.5 text-sm font-medium text-status-pending'>
          Fast
        </span>
        <Drawn
          label='Show archived'
          track='relative h-5 w-9 rounded-full bg-action-primary'
          thumb='absolute top-[2px] left-[2px] h-4 w-4 translate-x-full rounded-full border border-background bg-background'
        />
      </Row>
    ),
    now: (
      <Row>
        <Toggle size='sm' defaultPressed aria-label='Fast mode'>
          Fast
        </Toggle>
        <Toggle size='sm' aria-label='Show archived'>
          Show archived
        </Toggle>
      </Row>
    ),
    kind: 'undecided',
    mapping: 'D4: filters become Toggle, menu switches become menu check items',
    what: 'The plan makes filters Toggles. Not applied; Show archived and the DeskMetrics filter are an open Switch vs Toggle conflict.',
    why: 'D4 is open; Fast mode was held back.',
    decision: D_D4,
  },
];

export const SWITCH_STORY: ComponentStory = {
  id: 'switch',
  status: 'migrated',
  summary:
    'ui/Switch now draws the package Switch, so about 110 switches share one look; the hand-built and Radix switches moved onto it and send the same analytics events.',
  artifact: ARTIFACT,
  groups,
  behaviour: [
    {
      id: 'analytics',
      title: 'Analytics are reported by the wrapper',
      before:
        'The tracker read data-track-* off the old button: one SWITCH / name / { toChecked } event per click, Space or Enter.',
      now: 'The wrapper reports the event from its change handler with the same category, name, label and payload. The package switch is a span with a hidden checkbox; the wrapper marks both data-track-managed so the tracker adds no second event, and a caller’s data-track-* props are used, never forwarded.',
      why: 'Measured 15 Dec: with the package Switch alone, label clicks and keyboard toggles sent no event, and a tracked parent got two. Reporting from the change handler keeps one event per toggle. QA compared events before and after on several screens (99 of 99 identical for the hand-built sites).',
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
      now: 'They use ui/Switch; the dependency is dropped from the dashboard.',
      why: 'Batch 2 (commit aba6f85804).',
    },
  ],
  decisions: [
    {
      title: 'V1 · On colour',
      activeColor: true,
      detail: 'Applied: primary. No ruling recorded.',
      options: [
        { label: 'Primary (applied)', preview: <Switch defaultChecked aria-label='primary' /> },
        {
          label: 'foreground/80, as in Figma',
          preview: (
            <Switch defaultChecked className='data-checked:bg-foreground/80' aria-label='fg' />
          ),
        },
      ],
    },
    {
      title: 'V1 · Size and off colour',
      detail: 'Applied: stock size and stock input off colour.',
      options: [
        {
          label: 'Stock default and sm (applied)',
          preview: (
            <>
              <Switch defaultChecked aria-label='default' />
              <Switch defaultChecked size='sm' aria-label='sm' />
            </>
          ),
        },
        { label: 'Keep 36x20 with a package edit', note: 'Not built.' },
      ],
    },
    {
      title: 'D3 · May a switch wait for Save?',
      options: [
        {
          label:
            'Split: Save-bar pages stay Switch, dialogs and forms become Checkbox (recommended)',
        },
        { label: 'Every switch stays a Switch' },
      ],
    },
    {
      title: 'D4 · Filters and view options',
      options: [
        { label: 'Never a switch: Toggle or menu check items (recommended)' },
        { label: 'Leave as Switch' },
      ],
    },
  ],
  tokens: SWITCH_TOKENS,
};
