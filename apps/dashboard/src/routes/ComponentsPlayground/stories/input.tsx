import type { ComponentProps, ReactElement } from 'react';
import { SearchDefault as Search } from '@xyne/icons';
import { Input } from '@xyne/ui/components/input';
import { cn } from '@/utils/classNames';
import {
  DECISIONS,
  Group,
  INPUT_TOKENS,
  OLD_INPUT,
  RevealedInput,
} from '../playgrounds/InputPlayground';
import type { ComponentStory, Knob, KnobValues } from './types';

/**
 * Input story, current to HEAD a1fb4079d3 (Input commits 8483d71714, d6e6ea52c1, f8cd987f10,
 * 4ce8c0b6f6, f1118bab8f, 49fba01719, 41c7e76c03, 7d16810b28, 4a0bcc8fda). "Before" draws main's
 * ui/Input (36px, rounded-md, px-3, 2px ring at ring/10) or the hand-made classes a raw input had;
 * "Now" is the real @xyne/ui Input with the size names the sites pass at HEAD. Counts come from a
 * source scan of apps/dashboard/src at HEAD (the playground and test files left out).
 */

/** Drawn the way main's ui/Input drew: 36px, rounded-md, px-3, 2px ring at ring/10. */
const OldInput = ({ className, ...rest }: ComponentProps<'input'>): ReactElement => (
  <input
    data-track-category='ComponentsPlayground'
    data-track-name='Old input sample'
    {...rest}
    className={cn(OLD_INPUT, className)}
  />
);

/** A raw input with its own look, drawn with the classes the hand-made fields used (no Input). */
const RawInput = ({ className, ...rest }: ComponentProps<'input'>): ReactElement => (
  <input
    data-track-category='ComponentsPlayground'
    data-track-name='Raw input sample'
    {...rest}
    className={cn('w-56 text-sm text-foreground outline-hidden', className)}
  />
);

/** The most common hand-made look: 38px, 10px corners, white fill. */
const NATIVE_BOXED =
  'h-[38px] rounded-[10px] border border-border bg-background px-3 placeholder:text-muted-foreground focus-visible:border-ring';
/** A card-filled look with 16px corners and 44px height, one of the 91 own looks. */
const NATIVE_CARD =
  'h-11 rounded-2xl border border-border bg-card px-4 placeholder:text-muted-foreground focus-visible:border-primary';

const SIZE_KNOB: Knob = {
  id: 'size',
  label: 'size',
  options: ['xs', 'sm', 'default', 'lg', 'xl'],
  default: 'lg',
};

type Size = 'xs' | 'sm' | 'default' | 'lg' | 'xl';
const sizeOf = (k: KnobValues): Size => (k['size'] ?? 'lg') as Size;

const STATE_KNOB: Knob = {
  id: 'state',
  label: 'state',
  options: ['rest', 'focus', 'invalid', 'disabled'],
  default: 'rest',
};

const FOCUS = 'border-ring ring-2 ring-ring/10';

export const INPUT_STORY: ComponentStory = {
  id: 'input',
  status: 'migrating',
  summary:
    'ui/Input is a plain pass-through of the package Input: 8px corners, 10px side padding, a height scale (xs 24 to xl 40), a red invalid ring and a show/hide eye on every password field. 225 Input tags in 124 files now use it, including 115 raw boxed inputs moved in batch 2. About 200 raw inputs (search with icon, prefix or suffix, borderless inline, number, date) are still to move. Textarea is a separate migration and is not on the package yet.',
  artifact: 'https://claude.ai/artifact/Fxx4QZJDVqzYEWYqWGqhFm',
  migration: {
    from: 'Dashboard ui/Input (36px, rounded-md, flat variant) plus 115 hand-made boxed <input> elements',
    wrapper: '@/components/ui/Input (logic only: nothing, it re-exports the package Input)',
    to: '@xyne/ui/components/input',
    removed: [
      "ui/Input's own markup and its flat variant",
      "the Webhook and Preferences sites' own password toggles",
      'the hand-made field classes at the 115 migrated raw inputs',
    ],
    note: 'Sites keep importing ui/Input. Textarea, InputGroup for search and prefix fields, and the borderless inline fields are still to do.',
  },
  groups: [
    {
      id: 'boxed',
      name: 'Boxed field (ui/Input)',
      category: 'Fields',
      sites: '225 Input tags in 124 files',
      where: [
        'routes/AuthScreen/AuthScreen.tsx:900',
        'components/Tickets/TicketsHeader/TicketsHeader.tsx:269',
        'routes/SdlcScreen/SdlcScreen.tsx:3002',
        'components/Automation/AutomationBuilder/AutomationBuilder.tsx:1877',
      ],
      kind: 'look',
      stage: 'center',
      mapping:
        "<Input size='lg' /> (122 sites); xl 59, default 15 plus 19 that pass no size, sm 7, xs 3",
      what: 'Corners go from 6px to 8px and side padding from 12px to 10px; text colour is inherited. Fields that were 36px (the old default) stay 36px through size lg. The 11 sites that used the flat look take the same field.',
      why: 'Ruled in D1 to D4 and O1 to O5 (21 Dec): the package look replaces the dashboard one, and the old 36px height is kept as size lg so nothing shifts. The flat look is dropped (O3).',
      decision: {
        id: 'O3',
        note: 'No flat look: the 11 former flat sites use the package Input as it is.',
        state: 'ruled',
      },
      before: <OldInput aria-label='Boxed before' placeholder='Name' className='w-56' />,
      now: (k: KnobValues) => (
        <Input aria-label='Boxed' size={sizeOf(k)} placeholder='Name' className='w-56' />
      ),
      knobs: [SIZE_KNOB],
    },
    {
      id: 'native-boxed',
      name: 'Raw boxed fields on the package',
      category: 'Fields',
      sites: '115 in 75 files',
      where: [
        'routes/AIScreen/library/agents/detail/connections/AgentConnectionsTabV2.tsx:282',
        'components/Chat/SearchResults/filters/FiltersModal.tsx:237',
        'components/FileViewer/PdfViewer.tsx:511',
        'routes/RecordingDetailScreen/RecordingDetailScreen.tsx:387',
      ],
      kind: 'look',
      mapping: '<Input size=… /> (size is the nearest on the scale for each field)',
      what: 'Raw <input> elements with their own corners (4 to 16px), white or card fills and coral, blue or primary focus borders now take the package Input: 8px corners, transparent fill, grey border, 10px padding and the quiet 2px focus ring. 91 of the 115 had an own look. Types, handlers, autoComplete, data-track-* and test ids are unchanged. Five borderless inputs inside other boxes were left for later.',
      why: 'Batch 2 (22 Dec, five groups, each QA-cleared and committed: f1118bab8f, 49fba01719, 41c7e76c03, 7d16810b28, 4a0bcc8fda). The user ruled the package look for every field in in4 (23 Dec).',
      decision: {
        id: 'in4',
        note: 'Ruled A (23 Dec): the package look at all 91 own-look fields.',
        state: 'ruled',
      },
      before: (
        <div className='flex flex-col gap-2'>
          <RawInput aria-label='Hand-made before' placeholder='Name' className={NATIVE_BOXED} />
          <RawInput aria-label='Card before' placeholder='Name' className={NATIVE_CARD} />
        </div>
      ),
      now: (k: KnobValues) => (
        <div className='flex flex-col gap-2'>
          <Input
            aria-label='Hand-made now'
            size={sizeOf({ size: k['size'] ?? 'xl' })}
            placeholder='Name'
            className='w-56'
          />
          <Input
            aria-label='Card now'
            size={sizeOf({ size: k['size'] ?? 'xl' })}
            placeholder='Name'
            className='w-56'
          />
        </div>
      ),
      knobs: [{ ...SIZE_KNOB, default: 'xl' }],
    },
    {
      id: 'number',
      name: 'Number',
      category: 'Fields',
      sites: '5 on the package',
      where: [
        'components/Settings/Preferences/Preferences.tsx:1045',
        'components/Automation/AutomationBuilder/StepCard/WebhookStepForm.tsx:330',
        'components/Automation/AutomationBuilder/ScheduleCard/ScheduleCard.tsx:156',
      ],
      kind: 'look',
      mapping: "<Input type='number' size='lg' />",
      what: 'The same change as the boxed field: 8px corners, 10px padding, 36px high through size lg. About 17 raw number inputs (for example StageFormFields.tsx:215) have not moved yet.',
      why: 'It follows the boxed field ruling; no separate ruling was needed for number inputs.',
      before: (
        <OldInput aria-label='Number before' type='number' defaultValue={4} className='w-24' />
      ),
      now: <Input aria-label='Number' size='lg' type='number' defaultValue={4} className='w-24' />,
    },
    {
      id: 'search-plain',
      name: 'Search with a type=search field',
      category: 'Fields',
      sites: '2 on the package',
      where: [
        'components/Automation/AutomationsList/AutomationsList.tsx:252',
        'components/Automation/AutomationApprovalsList/AutomationApprovalsList.tsx:111',
      ],
      kind: 'look',
      mapping: "<Input type='search' className='rounded-md pl-8 text-xs' /> (default size, 32px)",
      what: 'The two sites that already used ui/Input for a search box keep the 32px height (it is now the package default size) and their pl-8 and text-xs classes; corners stay rounded-md. The other plain search boxes (about 18) are still raw inputs.',
      why: 'They follow the boxed field ruling. Their own icon, padding and text size are kept by the sites.',
      before: (
        <div className='relative w-56'>
          <Search className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground' />
          <OldInput
            aria-label='Search before'
            type='search'
            placeholder='Search…'
            className='h-8 w-full rounded-md pl-8 text-xs'
          />
        </div>
      ),
      now: (
        <div className='relative w-56'>
          <Search className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground' />
          <Input
            aria-label='Search'
            type='search'
            placeholder='Search…'
            className='rounded-md pl-8 text-xs'
          />
        </div>
      ),
    },
    {
      id: 'password',
      name: 'Password',
      category: 'Fields',
      sites: 'about 18 in 12 files',
      where: [
        'routes/AuthScreen/AuthScreen.tsx:900',
        'components/Settings/Preferences/Preferences.tsx:1197',
        'components/Automation/AutomationBuilder/StepCard/WebhookStepForm.tsx:467',
        'components/FilePreview/previewers/PdfPreview.tsx:124',
        'routes/WorkspaceManagementScreen/RepositoryCredentialsTab.tsx:247',
      ],
      kind: 'look',
      mapping: "<Input type='password' />",
      what: 'Every password field now draws an eye button at the end to show or hide the text, sign-in and sign-up included. The group is the box you see, 36px high at lg. The eye adds one Tab stop.',
      why: 'The user asked for show/hide on password fields (relayed 21 Dec); in5 ruled it for sign-in and sign-up too (23 Dec, A). The eye lives in the package, so the Webhook and Preferences sites dropped their own toggles (4ce8c0b6f6).',
      decision: {
        id: 'in5',
        note: 'Ruled A (23 Dec): eye on all password fields, login included.',
        state: 'ruled',
      },
      before: (
        <OldInput
          aria-label='Password before'
          type='password'
          defaultValue='hunter2-secret'
          className='w-56'
        />
      ),
      now: (
        <div className='flex flex-col gap-2'>
          <Input
            aria-label='Password hidden'
            size='lg'
            type='password'
            defaultValue='hunter2-secret'
            className='w-56'
          />
          <RevealedInput size='lg' />
        </div>
      ),
    },
    {
      id: 'heights',
      name: 'Heights rounded up to the scale',
      category: 'Sizes',
      sites: 79,
      where: [
        'components/ui/DateTimePicker/DateTimePicker.tsx:251 (38 to 40)',
        'components/AppSidebar/WorkspaceSwitcher.tsx:500 (34 to 36)',
        'components/Settings/Preferences/Preferences.tsx:357 (30 to 32)',
        'routes/AIScreen/library/agents/detail/activity/CreateScheduleDialog.tsx:129 (44 to 40)',
      ],
      kind: 'look',
      stage: 'center',
      mapping: "38 to <Input size='xl' /> (40), 34 to size='lg' (36), 30 to size='default' (32)",
      what: 'In-between heights round up to the next size on the scale: 38 becomes 40, 34 becomes 36, 30 becomes 32. Fields at 44 or taller (including a 48px one) snap to 40. Of the 79 fields, 29 were 38px, 11 were 44px, 11 were 30px, 10 were 34px and 1 was 48px, with a few others. Fields get up to 2px taller, or up to 8px shorter for the tallest.',
      why: 'The 21 Dec sizing rule puts every height on the scale. The user ruled the rounding in in3 (23 Dec, A).',
      decision: {
        id: 'in3',
        note: 'Ruled A (23 Dec): in-between heights round up; 44px and taller snap to 40.',
        state: 'ruled',
      },
      before: (
        <div className='flex flex-col gap-2'>
          <RawInput
            aria-label='38 before'
            placeholder='38px'
            className='h-[38px] rounded-lg border border-border bg-background px-3'
          />
          <RawInput
            aria-label='34 before'
            placeholder='34px'
            className='h-[34px] rounded-lg border border-border bg-background px-3'
          />
          <RawInput
            aria-label='30 before'
            placeholder='30px'
            className='h-[30px] rounded-lg border border-border bg-background px-3'
          />
        </div>
      ),
      now: (
        <div className='flex flex-col gap-2'>
          <Input aria-label='xl now' size='xl' placeholder='40px (xl)' className='w-56' />
          <Input aria-label='lg now' size='lg' placeholder='36px (lg)' className='w-56' />
          <Input
            aria-label='default now'
            size='default'
            placeholder='32px (default)'
            className='w-56'
          />
        </div>
      ),
    },
    {
      id: 'sdlc-research',
      name: 'New Research page: Title and Folder',
      category: 'Sizes',
      sites: 2,
      where: ['routes/SdlcScreen/SdlcScreen.tsx:2973', 'routes/SdlcScreen/SdlcScreen.tsx:3002'],
      kind: 'look',
      mapping: "<Input size='xl' className='text-[13.5px]' />",
      what: 'The two 38px fields go to 40px (xl), with 8px corners. The 13.5px text stays.',
      why: 'in1 (23 Dec, A): rounded up to the scale, no one-off 38px class.',
      decision: {
        id: 'in1',
        note: 'Ruled A (23 Dec): keep 40px (xl) for the two Research page fields.',
        state: 'ruled',
      },
      before: (
        <RawInput
          aria-label='Title before'
          placeholder='Title'
          className='h-[38px] rounded-lg border border-border bg-background px-3 text-[13.5px]'
        />
      ),
      now: (
        <Input
          aria-label='Title now'
          size='xl'
          placeholder='Title'
          className='w-56 text-[13.5px]'
        />
      ),
    },
    {
      id: 'prefs-password',
      name: 'Preferences: change password',
      category: 'Sizes',
      sites: 3,
      where: [
        'components/Settings/Preferences/Preferences.tsx:1197',
        'components/Settings/Preferences/Preferences.tsx:1212',
        'components/Settings/Preferences/Preferences.tsx:1227',
      ],
      kind: 'look',
      mapping: "<Input type='password' size='xl' />",
      what: 'The three 38px native fields with a hand-placed eye become 40px package Inputs with the package eye.',
      why: 'in2 (23 Dec, A): rounded up to 40px, with the new show/hide eye.',
      decision: {
        id: 'in2',
        note: 'Ruled A (23 Dec): keep 40px (xl) for the three change-password fields.',
        state: 'ruled',
      },
      before: (
        <RawInput
          aria-label='Current password before'
          type='password'
          defaultValue='hunter2-secret'
          className='h-[38px] rounded-lg border border-border bg-background px-3'
        />
      ),
      now: (
        <Input
          aria-label='Current password now'
          size='xl'
          type='password'
          defaultValue='hunter2-secret'
          className='w-56'
        />
      ),
    },
    {
      id: 'states',
      name: 'Focus, invalid and disabled',
      category: 'States',
      sites: '225 Input tags',
      kind: 'look',
      mapping: 'aria-invalid, disabled',
      what: 'Invalid fields now draw a red border and a 2px red ring (the old Input had no invalid style, so a field that already set aria-invalid, such as the webhook URL, now shows red). Focus stays a quiet 2px ring at 10% and turns every field to the neutral ring; the coral, blue, amber, primary and desk-accent focus borders on the 115 raw inputs are gone. Disabled fields get a light tint on top of the 50% fade.',
      why: 'O1 keeps the dashboard focus ring (2px, ring/10) in place of stock 3px at 50%. O2 ruled red for aria-invalid. The 20 Dec focus-colour rule applies to every field. The disabled tint is stock.',
      decision: {
        id: 'O2',
        note: 'aria-invalid draws a red border and ring, as the package does.',
        state: 'ruled',
      },
      before: (
        <OldInput
          aria-label='State before'
          placeholder='Placeholder'
          className='w-40'
          aria-invalid
        />
      ),
      now: (k: KnobValues) => (
        <Input
          aria-label='State now'
          size='lg'
          placeholder='Placeholder'
          aria-invalid={k['state'] === 'invalid' || undefined}
          disabled={k['state'] === 'disabled'}
          className={cn('w-40', k['state'] === 'focus' && FOCUS)}
        />
      ),
      knobs: [{ ...STATE_KNOB, default: 'invalid' }],
    },
    {
      id: 'datetime-past',
      name: 'Date-time: a time in the past',
      category: 'States',
      sites: 2,
      where: [
        'components/ui/DateTimePicker/DateTimePicker.tsx:251',
        'components/ui/DateTimePicker/DateTimePicker.tsx:281',
      ],
      kind: 'look',
      mapping:
        "<Input size='xl' aria-invalid={isPast || undefined} className='text-center font-medium' />",
      what: 'The hours and minutes boxes used to turn pink (red-50 fill, red-300 border, dark red text) for a time in the past. They now set aria-invalid, so they show the package red border and 2px ring with no red fill or text. A future time clears it; Confirm stays disabled while the time is past.',
      why: 'in6 (23 Dec, A): the package look. QA checked the state by hand (22 Dec).',
      decision: {
        id: 'in6',
        note: 'Ruled A (23 Dec): red border and ring only; the red fill and text are not brought back.',
        state: 'ruled',
      },
      before: (
        <RawInput
          aria-label='Past before'
          defaultValue='03'
          className='h-[38px] w-14 rounded-md border border-red-300 bg-red-50 text-center font-medium text-red-900'
        />
      ),
      now: (
        <Input
          aria-label='Past now'
          size='xl'
          defaultValue='03'
          aria-invalid
          className='w-14 text-center font-medium'
        />
      ),
    },
    {
      id: 'readonly',
      name: 'Read-only fields',
      category: 'States',
      sites: 2,
      where: [
        'components/Chat/XyneAISidebar/components/SettingsModal.tsx:436',
        'components/xyne-desk/DeskSettings/tabs/InboxTab.tsx:396',
      ],
      kind: 'look',
      mapping: "<Input readOnly className='cursor-default bg-muted text-muted-foreground' />",
      what: 'The package Input has no read-only look, so the system-managed skill name keeps its grey fill and muted text through classes on the site. It grows from 38 to 40px and the text sits about 2px further left. The Inbox send-as alias is also disabled and loses its muted fill; it keeps cursor-default and its aria-invalid red state.',
      why: 'in7 (23 Dec, A): no read-only look in the package; the site keeps its own.',
      decision: {
        id: 'in7',
        note: 'Ruled A (23 Dec): no package read-only look; sites keep theirs.',
        state: 'ruled',
      },
      before: (
        <RawInput
          aria-label='Read-only before'
          readOnly
          defaultValue='skill-name'
          className='rounded-lg border border-border bg-muted px-3 py-2 text-muted-foreground cursor-default'
        />
      ),
      now: (
        <Input
          aria-label='Read-only now'
          size='xl'
          readOnly
          defaultValue='skill-name'
          className='w-56 cursor-default bg-muted text-muted-foreground'
        />
      ),
    },
    {
      id: 'group-search',
      name: 'Input-group search (not migrated)',
      category: 'Not migrated',
      sites: '68 (21 Dec scan)',
      where: ['a search icon and a borderless field in a shared box'],
      kind: 'none',
      later: true,
      mapping: 'InputGroup (in the package)',
      what: 'Nothing changed yet. These boxes are still hand-made.',
      why: 'The package InputGroup exists (added with the password eye) but the sites wait for their own batch (O5 ruled InputGroup as the target).',
      decision: {
        id: 'O5',
        note: 'Search-with-icon fields move to the package InputGroup in a later batch.',
        state: 'ruled',
      },
      before: (
        <Group>
          <Search className='size-4 text-muted-foreground' />
          <span className='text-muted-foreground'>Search</span>
        </Group>
      ),
      now: (
        <Group>
          <Search className='size-4 text-muted-foreground' />
          <span className='text-muted-foreground'>Search</span>
        </Group>
      ),
    },
    {
      id: 'group-affix',
      name: 'Prefix or suffix (not migrated)',
      category: 'Not migrated',
      sites: '11 (21 Dec scan)',
      kind: 'none',
      later: true,
      mapping: 'InputGroup with addons',
      what: 'Nothing changed yet. These boxes with a text prefix or suffix are still hand-made.',
      why: 'They wait for the InputGroup batch with the search fields.',
      before: (
        <Group>
          <span className='text-muted-foreground'>https://</span>
          <span>xyne.ai</span>
        </Group>
      ),
      now: (
        <Group>
          <span className='text-muted-foreground'>https://</span>
          <span>xyne.ai</span>
        </Group>
      ),
    },
    {
      id: 'inline',
      name: 'Borderless inline edit (not migrated)',
      category: 'Not migrated',
      sites: '56 (21 Dec scan)',
      kind: 'none',
      later: true,
      mapping: "<Input className='border-transparent' /> (planned, per site)",
      what: 'Nothing changed yet. The in-place edit fields are still raw inputs.',
      why: 'They wait for the shared ghost look (O4 ruled it for Input and Textarea together).',
      decision: {
        id: 'O4',
        note: 'Input and Textarea share one ghost look for borderless inline fields.',
        state: 'ruled',
      },
      before: (
        <input
          aria-label='Inline before'
          defaultValue='Untitled ticket'
          data-track-category='ComponentsPlayground'
          data-track-name='Inline edit sample'
          className='w-56 bg-transparent text-sm outline-hidden'
        />
      ),
      now: (
        <input
          aria-label='Inline now'
          defaultValue='Untitled ticket'
          data-track-category='ComponentsPlayground'
          data-track-name='Inline edit sample'
          className='w-56 bg-transparent text-sm outline-hidden'
        />
      ),
    },
    {
      id: 'other-raw',
      name: 'Date, time and other raw fields (not migrated)',
      category: 'Not migrated',
      sites: '23 date or time (plus about 17 number and 18 search)',
      where: [
        'components/ui/ScheduleMessageDialog/ScheduleMessageDialog.tsx:204',
        'components/ui/UserProfile/UserProfile.tsx:971',
        'components/Tickets/StageFormFields/StageFormFields.tsx:215',
      ],
      kind: 'none',
      later: true,
      mapping: '— (to be planned)',
      what: 'Nothing changed yet. The date, time and datetime-local inputs and about 17 raw number and 18 raw plain search inputs are still hand-made. In total about 200 raw text-like inputs remain at HEAD.',
      why: 'Batch 2 moved only the raw boxed fields. These kinds wait for their own plan.',
      before: (
        <input
          aria-label='Date before'
          type='date'
          data-track-category='ComponentsPlayground'
          data-track-name='Raw date sample'
          className='w-40 rounded-md border border-border bg-background px-2 py-1 text-sm outline-hidden'
        />
      ),
      now: (
        <input
          aria-label='Date now'
          type='date'
          data-track-category='ComponentsPlayground'
          data-track-name='Raw date sample'
          className='w-40 rounded-md border border-border bg-background px-2 py-1 text-sm outline-hidden'
        />
      ),
    },
  ],
  behaviour: [
    {
      id: 'password-reveal',
      title: 'Password show and hide',
      before:
        'A password field showed dots only. A few sites (Webhook) had their own toggle button.',
      now: 'Every type=password Input has an eye button, sign-in and sign-up included. A click swaps between password and text and keeps focus and the caret in the field. The field returns to password before its form submits. The eye adds one Tab stop. revealable={false} turns it off.',
      why: 'User instruction relayed 21 Dec; in5 (23 Dec, A) kept it on sign-in and sign-up. The behaviour lives in the package; the Webhook and Preferences sites dropped their own toggles (commit 4ce8c0b6f6).',
      decision: {
        id: 'in5',
        note: 'Ruled A (23 Dec): eye on all password fields, login included.',
        state: 'ruled',
      },
    },
    {
      id: 'password-blur',
      title: 'Password fields skip the BLUR analytics event',
      before: 'Every input sent a BLUR event when it lost focus.',
      now: 'The global click tracker skips BLUR for fields marked data-password, so pressing the eye is not logged as leaving the field.',
      why: 'The eye button moves focus out of the field for a moment; without the skip it would log false BLURs. The wrapper tests cover data-track attributes and BLUR for other fields.',
    },
    {
      id: 'native-id',
      title: 'Generated ids on fields without one',
      before: 'A field with no id had none.',
      now: 'Base UI gives every Input an id of its own (base-ui-…) unless the site passes one. Sites that need a label link pass their own id with htmlFor.',
      why: 'Package behaviour. No ruling recorded; the stock behaviour was kept.',
    },
  ],
  decisions: DECISIONS,
  tokens: INPUT_TOKENS,
};
