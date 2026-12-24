import type { ComponentProps, ReactElement } from 'react';
import { Search } from 'lucide-react';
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

/** Drawn the way the dashboard's old ui/Input drew: 36px, rounded-md, px-3, 1px ring at ring/10. */
const OldInput = ({ className, ...rest }: ComponentProps<'input'>): ReactElement => (
  <input
    data-track-category='ComponentsPlayground'
    data-track-name='Old input sample'
    {...rest}
    className={cn(OLD_INPUT, className)}
  />
);

/** The native boxed fields that were hand-made at 38px, as they looked before. */
const NATIVE_BOXED =
  'h-[38px] w-56 rounded-[10px] border border-border bg-background px-3 text-sm text-foreground outline-hidden placeholder:text-muted-foreground focus-visible:border-ring';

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
  status: 'migrated',
  summary:
    'ui/Input is now a plain pass-through of the package Input: 8px corners, 10px side padding, a height scale (xs 24 to xl 40), a red invalid ring and a password show/hide eye. Search-with-icon, prefix/suffix and inline-edit fields are not migrated yet.',
  artifact: 'https://claude.ai/artifact/Fxx4QZJDVqzYEWYqWGqhFm',
  groups: [
    {
      id: 'boxed',
      name: 'Boxed field',
      category: 'Fields',
      sites: 264,
      where: ['ui/Input default, used across account, desk, tickets, chat, automation, SDLC'],
      kind: 'look',
      stage: 'center',
      mapping: "<Input size='lg' />",
      what: 'Corners go from 6px to 8px and side padding from 12px to 10px. Text colour is now inherited. Height stays 36px through size lg. The 11 sites that used the flat look take the same field.',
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
      id: 'number',
      name: 'Number',
      category: 'Fields',
      sites: 33,
      where: ["<Input type='number' />"],
      kind: 'look',
      mapping: "<Input type='number' />",
      what: 'Same change as the boxed field: 8px corners, 10px padding, 36px high through size lg.',
      why: 'It follows the boxed field ruling; no separate ruling was recorded for number inputs.',
      before: (
        <OldInput aria-label='Number before' type='number' defaultValue={4} className='w-24' />
      ),
      now: <Input aria-label='Number' size='lg' type='number' defaultValue={4} className='w-24' />,
    },
    {
      id: 'search-plain',
      name: 'Search without icon',
      category: 'Fields',
      sites: 29,
      kind: 'look',
      mapping: "<Input type='search' />",
      what: 'Same change as the boxed field: 8px corners, 10px padding, 36px high through size lg.',
      why: 'It follows the boxed field ruling; no separate ruling was recorded for search inputs.',
      before: (
        <OldInput aria-label='Search before' type='search' placeholder='Search…' className='w-56' />
      ),
      now: (
        <Input aria-label='Search' size='lg' type='search' placeholder='Search…' className='w-56' />
      ),
    },
    {
      id: 'native-boxed',
      name: 'Hand-made boxed fields',
      category: 'Fields',
      sites: 115,
      where: ['75 files in five groups (account, AI, desk, chat editor, work)'],
      kind: 'look',
      mapping: '<Input size=… />',
      what: 'Raw <input> elements with their own border, radius and fill were moved onto the package Input. They take the package corners, padding and focus ring. Their off-scale heights (24 to 48px) round to the nearest size on the scale.',
      why: 'Done in batch 2 (22 Dec) so every boxed field shares one look. Each group went through the QA session before it counted as done. How off-scale heights round (38, 30, 34px) was raised with the user; no separate ruling is recorded here.',
      before: (
        <input
          aria-label='Native before'
          placeholder='Name'
          data-track-category='ComponentsPlayground'
          data-track-name='Native input sample'
          className={NATIVE_BOXED}
        />
      ),
      now: (k: KnobValues) => (
        <Input
          aria-label='Native now'
          size={sizeOf({ size: k['size'] ?? 'xl' })}
          placeholder='Name'
          className='w-56'
        />
      ),
      knobs: [{ ...SIZE_KNOB, default: 'xl' }],
    },
    {
      id: 'tall-review',
      name: 'Fields taller than 40px',
      category: 'Fields',
      sites: 14,
      where: [
        'Chat/Info/Info.tsx:991',
        'CreateScheduleDialog.tsx:125',
        'AppsMarketplaceScreen/CreateAppDialog.tsx:182',
        'SdlcScreen.tsx:2995',
      ],
      kind: 'undecided',
      mapping: "<Input size='xl' />",
      what: 'Fields that were 44 to 52px (and the two 38px SDLC fields) snap to xl, 40px. They get shorter, or taller by 2px for the SDLC ones.',
      why: 'The 21 Dec sizing rule puts every height on the scale. The user has not signed off these 14 individual snaps; the review page keeps them on a NEEDS REVIEW card.',
      decision: {
        id: 'NEEDS REVIEW',
        note: 'Height snaps for the 14 fields above 40px wait for the user to look at the before and after.',
        state: 'open',
      },
      before: <OldInput aria-label='Tall before' placeholder='Name' className='h-11 w-56' />,
      now: <Input aria-label='Tall now' size='xl' placeholder='Name' className='w-56' />,
    },
    {
      id: 'password',
      name: 'Password',
      category: 'Fields',
      sites: 11,
      where: ['Webhook secret', 'Preferences (3 fields)', 'login and account password fields'],
      kind: 'look',
      mapping: "<Input type='password' />",
      what: 'Every password field now draws an eye button at the end to show or hide the text. The group is the box you see, 36px high at lg.',
      why: 'The user asked for show/hide on password fields (relayed 21 Dec). The eye lives in the package, so sites no longer build their own toggle.',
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
      id: 'states',
      name: 'Focus, invalid and disabled',
      category: 'States',
      sites: 264,
      kind: 'look',
      mapping: 'aria-invalid, disabled',
      what: 'Invalid fields now draw a 2px red ring (the old Input had no invalid style). Focus stays a quiet 2px ring at 10%. Disabled fields get a light tint on top of the 50% fade.',
      why: 'O1 keeps the dashboard focus ring (2px, ring/10) in place of stock 3px at 50%. O2 ruled red for aria-invalid. The disabled tint is stock.',
      decision: {
        id: 'O2',
        note: 'aria-invalid draws a red border and ring, as the package does.',
        state: 'ruled',
      },
      before: (
        <OldInput aria-label='State before' placeholder='Placeholder' className='w-40' disabled />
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
      knobs: [STATE_KNOB],
    },
    {
      id: 'group-search',
      name: 'Input-group search (not migrated)',
      category: 'Not migrated',
      sites: 114,
      where: ['a search icon and a borderless field in a shared box'],
      kind: 'none',
      mapping: 'InputGroup (in the package)',
      what: 'Nothing changed yet. These 114 boxes are still hand-made.',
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
      sites: 20,
      kind: 'none',
      mapping: 'InputGroup with addons',
      what: 'Nothing changed yet. These 20 boxes with a text prefix or suffix are still hand-made.',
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
      sites: 67,
      kind: 'none',
      mapping: "<Input className='border-transparent' /> (planned, per site)",
      what: 'Nothing changed yet. The 67 in-place edit fields are still raw inputs.',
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
  ],
  behaviour: [
    {
      id: 'password-reveal',
      title: 'Password show and hide',
      before:
        'A password field showed dots only. A few sites (Webhook) had their own toggle button.',
      now: 'Every type=password Input has an eye button. A click swaps between password and text and keeps focus and the caret in the field. The field returns to password before its form submits. revealable={false} turns it off.',
      why: 'User instruction relayed 21 Dec. The behaviour lives in the package; the Webhook and Preferences sites dropped their own toggles (commit 4ce8c0b6f6).',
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
      now: 'Base UI gives every Input an id of its own (base-ui-…) unless the site passes one.',
      why: 'Package behaviour. No ruling recorded; the stock behaviour was kept.',
    },
  ],
  decisions: DECISIONS,
  tokens: INPUT_TOKENS,
};
