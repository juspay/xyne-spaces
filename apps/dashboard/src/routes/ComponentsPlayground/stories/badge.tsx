import { Badge } from '@xyne/ui/components/badge';
import { Button } from '@xyne/ui/components/button';
import { XIcon, CircleIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { BADGE_TOKENS, DashBadge } from '../playgrounds/BadgePlayground';
import type { ComponentStory, DecisionRef, StoryGroup } from './types';

const NOTION_ROW = 'flex flex-wrap items-center gap-2';

const D_DESTRUCTIVE: DecisionRef = {
  id: 'destructive',
  note: 'Failed statuses take the stock destructive tint, not a solid red. Ruled 22 Dec.',
  state: 'ruled',
};
const D_TONES: DecisionRef = {
  id: 'tones',
  note: 'Success and info are tints in the package, on the status tokens, like destructive. Edited 21 Dec.',
  state: 'ruled',
};
const D_CHIP: DecisionRef = {
  id: 'chip-colour',
  note: 'The removable selection chips use the package info variant. Ruled 22 Dec ("use info").',
  state: 'ruled',
};
const D_B: DecisionRef = {
  id: 'B',
  note: 'Unread count colour: coral in the sidebar, green in the command menu before. Not ruled in the notes.',
  state: 'open',
};
const D_HEIGHT: DecisionRef = {
  id: '6',
  note: 'Height: accept the package 20px instead of the old 22px (the plan recommends it).',
  state: 'ruled',
};

const palette: readonly (readonly [string, string])[] = [
  ['Call', 'bg-lime-100 text-lime-700'],
  ['Mailbox', 'bg-blue-100 text-blue-700'],
  ['Slack', 'bg-fuchsia-100 text-fuchsia-700'],
];

const groups: readonly StoryGroup[] = [
  {
    id: 'neutral-secondary',
    name: 'Neutral label, secondary',
    category: 'Labels',
    sites: 17,
    where: ['AuditTab:189', 'RequestsTab:791', 'ScheduledTab:267', 'CallsTab:348'],
    before: <DashBadge variant='secondary'>Admin</DashBadge>,
    now: <Badge variant='secondary'>Admin</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'Same grey pill, now 20px tall instead of 22px. No call-site change.',
    why: 'The package Badge is h-5. Accepting 20px was the recommendation on the plan (decision 6).',
    decision: D_HEIGHT,
  },
  {
    id: 'neutral-outline',
    name: 'Neutral label, outline',
    category: 'Labels',
    sites: 5,
    where: [
      'DuplicateTicketsBanner:128',
      'KnowledgeTab:181',
      'SettingsScreen:626',
      'UsageTables:469',
    ],
    before: (
      <div className={NOTION_ROW}>
        <DashBadge variant='outline'>Duplicate</DashBadge>
        <DashBadge variant='outline' className='text-muted-foreground'>
          Optional
        </DashBadge>
      </div>
    ),
    now: (
      <div className={NOTION_ROW}>
        <Badge variant='outline'>Duplicate</Badge>
        <Badge variant='outline' className='text-muted-foreground'>
          Optional
        </Badge>
      </div>
    ),
    kind: 'look',
    mapping: "variant='outline'",
    what: 'Same outlined pill, 20px tall instead of 22px.',
    why: 'Package height (decision 6).',
    decision: D_HEIGHT,
  },
  {
    id: 'date-pill',
    name: 'Date pill, outline on background',
    category: 'Labels',
    sites: 1,
    where: ['DatePill:81'],
    before: (
      <DashBadge variant='outline' className='bg-background'>
        Today
      </DashBadge>
    ),
    now: (
      <Badge variant='outline' className='bg-background'>
        Today
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='outline' className='bg-background'",
    what: 'Same pill, 20px tall instead of 22px.',
    why: 'Package height (decision 6).',
    decision: D_HEIGHT,
  },
  {
    id: 'mono',
    name: 'Mono id, secondary',
    category: 'Labels',
    sites: 1,
    where: ['ScheduledTab:262'],
    before: (
      <DashBadge variant='secondary' className='font-mono'>
        0 9 * * 1
      </DashBadge>
    ),
    now: (
      <Badge variant='secondary' className='font-mono'>
        0 9 * * 1
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='secondary' className='font-mono'",
    what: 'Same monospace pill, 20px tall instead of 22px.',
    why: 'Package height (decision 6).',
    decision: D_HEIGHT,
  },
  {
    id: 'tiny',
    name: 'Tiny neutral label, 10px',
    category: 'Sizes',
    sites: 1,
    where: ['McpV2:149 ("OAuth")'],
    before: (
      <DashBadge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
        OAuth
      </DashBadge>
    ),
    now: <Badge variant='secondary'>OAuth</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'The 10px override was dropped: the site now draws the stock 12px label.',
    why: 'No ruling recorded for dropping it; the site moved with the stock look. A small size (decision 5) was proposed for later and not added.',
  },
  {
    id: 'palette-status',
    name: 'Palette status (support source)',
    category: 'Status',
    sites: 1,
    where: ['SupportScreen:3316 (Call, Mailbox, Slack, App)'],
    before: (
      <div className={NOTION_ROW}>
        {palette.map(([label, cls]) => (
          <DashBadge
            key={label}
            variant='secondary'
            className={cn(
              'shrink-0 border-transparent px-1.5 py-0 text-[10px] leading-tight font-medium',
              cls,
            )}
          >
            {label}
          </DashBadge>
        ))}
      </div>
    ),
    now: (
      <div className={NOTION_ROW}>
        {palette.map(([label, cls]) => (
          <Badge key={label} variant='secondary' className={cn('shrink-0', cls)}>
            {label}
          </Badge>
        ))}
      </div>
    ),
    kind: 'look',
    mapping: "variant='secondary' + the palette classes",
    what: 'Still palette colours, but the 10px override is gone and the pill is 20px tall.',
    why: 'The palette classes are not tokens and stay light in Midnight. No ruling recorded on moving them to tones.',
  },
  {
    id: 'status-map',
    name: 'Status map',
    category: 'Status',
    sites: 12,
    where: [
      'NotionMigration:294',
      'RCASidebar:120',
      'ScheduledTab:294',
      'CallsTab:353',
      'SeriesTab:179',
    ],
    before: (
      <div className={NOTION_ROW}>
        <DashBadge variant='success'>Done</DashBadge>
        <DashBadge variant='primary'>Live</DashBadge>
        <DashBadge variant='destructive'>Failed</DashBadge>
        <DashBadge variant='secondary'>Draft</DashBadge>
      </div>
    ),
    now: ({ tone }) => (
      <div className={NOTION_ROW}>
        <Badge variant='success'>Done</Badge>
        <Badge variant='info'>Live</Badge>
        <Badge variant='destructive'>Failed</Badge>
        <Badge variant={tone === 'secondary' ? 'secondary' : 'outline'}>Draft</Badge>
      </div>
    ),
    knobs: [
      {
        id: 'tone',
        label: 'Neutral status',
        options: ['secondary', 'outline'],
        default: 'secondary',
      },
    ],
    kind: 'look',
    mapping: "variant='success' | 'info' | 'destructive' | 'secondary'",
    what: 'Solid fills became soft tints: green success, blue info (was blue-600), red destructive. Text is the status colour, not white.',
    why: "Package success and info were added as tints on the status tokens, matching the stock destructive (21 Dec). Token values stay as they were before the migration (23 Dec), so the tints' contrast is out of scope.",
    decision: D_TONES,
  },
  {
    id: 'failed',
    name: 'Failed status',
    category: 'Status',
    sites: 3,
    where: [
      'NotionMigration',
      'CallsAdminScreen.utils summary failed',
      'ClawSettingsScreen:199 (Invalid key)',
    ],
    before: <DashBadge variant='destructive'>Failed</DashBadge>,
    now: <Badge variant='destructive'>Failed</Badge>,
    kind: 'look',
    mapping: "variant='destructive'",
    what: 'Solid red with white text became the stock red tint with red text.',
    why: 'Ruled 22 Dec: failed statuses use the stock destructive; the package error tint was removed. The tint reads at about 3.3:1 in Classic and 3.6:1 in Midnight, below 4.5:1; the ruling accepted that.',
    decision: D_DESTRUCTIVE,
  },
  {
    id: 'connected',
    name: 'Connected, success with a dot',
    category: 'Status',
    sites: 2,
    where: ['ClawSettingsScreen:201', 'LocalHarnessSection:95'],
    before: (
      <DashBadge variant='success'>
        <CircleIcon className='fill-white' />
        Connected
      </DashBadge>
    ),
    now: (
      <Badge variant='success'>
        <CircleIcon data-icon='inline-start' className='fill-current' />
        Connected
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='success' + data-icon='inline-start'",
    what: 'Solid #57AB02 green became the green tint; the dot takes the text colour.',
    why: 'Success tone moved onto --status-success (21 Dec).',
    decision: D_TONES,
  },
  {
    id: 'sidebar-count',
    name: 'Unread count, sidebar',
    category: 'Counts',
    sites: 5,
    where: ['ChannelItemV2:245', 'ChatDirectory:1403', 'SortableSection:116'],
    before: (
      <DashBadge className='h-[18px] border border-sidebar-accent-ring bg-sidebar-primary px-1.5 font-mono text-sidebar-primary-foreground'>
        12
      </DashBadge>
    ),
    now: <Badge>12</Badge>,
    kind: 'look',
    mapping: '<Badge>',
    what: 'The mono font, 18px height, sidebar fill and ring were dropped: it is the stock default pill (primary fill).',
    why: 'The counts moved onto the package Badge with the stock look. Which colour a count should be is still open (B).',
    decision: D_B,
  },
  {
    id: 'palette-count',
    name: 'Unread count, command menu',
    category: 'Counts',
    sites: 2,
    where: ['ChannelCommandMenu:325', 'ChatDirectory:1323'],
    before: (
      <DashBadge variant='success' className='px-1.5 py-0 font-mono text-xs'>
        4
      </DashBadge>
    ),
    now: <Badge>4</Badge>,
    kind: 'look',
    mapping: '<Badge>',
    what: 'Green count became the default (coral) count, the same as the sidebar.',
    why: 'Counts were unified on the stock default when they moved. The notes record decision B as open, so treat the colour as unconfirmed.',
    decision: D_B,
  },
  {
    id: 'call-count',
    name: 'Active calls count',
    category: 'Counts',
    sites: 1,
    where: ['CallTriggerModal:154'],
    before: <DashBadge className='bg-background text-primary'>3</DashBadge>,
    now: <Badge variant='secondary'>3</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'Coral text on the background became the grey secondary pill.',
    why: 'No ruling recorded; the stock secondary was used when the site moved.',
  },
  {
    id: 'chip',
    name: 'Selected-value chip with remove',
    category: 'Chips',
    sites: 5,
    where: [
      'ForwardMessageModal:1057',
      'SearchUser:189',
      'SearchChannel:171',
      'SearchUserGroups:144',
      'Preferences:337',
    ],
    before: (
      <DashBadge variant='primary' className='gap-1 pr-1'>
        Priya
        <button type='button' aria-label='Remove Priya' className='rounded-full hover:bg-white/20'>
          <XIcon className='size-3' />
        </button>
      </DashBadge>
    ),
    now: (
      <Badge variant='info' className='flex items-center gap-1.5 pr-1'>
        Priya
        <Button
          size='icon-xs'
          variant='ghost'
          aria-label='Remove Priya'
          className='size-4 rounded-full'
        >
          <XIcon />
        </Button>
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='info' + a package ghost icon Button",
    what: 'Solid blue with white text became the soft blue info tint.',
    why: 'Ruled 22 Dec ("use info"). Text on the chip measures 4.3 to 4.5:1 in Classic and 4.7 to 5.8:1 in Midnight.',
    decision: D_CHIP,
  },
  {
    id: 'clickable',
    name: 'Clickable tag with remove',
    category: 'Chips',
    sites: 1,
    where: ['AddChannelForm:1731'],
    before: <DashBadge variant='secondary'>#design ×</DashBadge>,
    now: (
      <Badge variant='secondary' className='pr-0.5'>
        #design
        <Button
          size='icon-xs'
          variant='ghost'
          aria-label='Remove #design'
          className='size-4 rounded-full'
        >
          <XIcon />
        </Button>
      </Badge>
    ),
    kind: 'logic',
    mapping: 'Badge + a real remove button',
    what: 'The whole tag was a clickable span with no keyboard access; the remove is now a real button.',
    why: 'The analytics attributes had to move to a real button (plan note); the look is close to the old one.',
  },
];

export const BADGE_STORY: ComponentStory = {
  id: 'badge',
  status: 'migrated',
  summary:
    'All 43 ui/Badge sites moved onto the package Badge: pills are 20px, statuses are soft tints on the status tokens, and the ui/Badge file is gone.',
  artifact: 'https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG',
  groups,
  behaviour: [
    {
      id: 'chip-remove',
      title: 'Remove button on the clickable tag',
      before:
        'AddChannelForm tag was a span with onClick and the data-track attributes; no keyboard access.',
      now: 'A real button inside the Badge carries the click and the data-track attributes.',
      why: 'Plan finding: tracking must move to a real button. The other four chip sites already had a remove button and keep their data-track and data-ph attributes.',
    },
  ],
  decisions: [
    {
      title: 'Destructive: solid or tinted',
      detail: 'Ruled 22 Dec: the stock tint.',
      options: [
        {
          label: 'Solid red (before)',
          preview: <DashBadge variant='destructive'>Failed</DashBadge>,
        },
        { label: 'Stock tint (ruled)', preview: <Badge variant='destructive'>Failed</Badge> },
      ],
    },
    {
      title: 'Where the status tones live',
      detail: 'Success and info are package variants on the status tokens.',
      options: [
        {
          label: 'Package variants (done)',
          preview: (
            <>
              <Badge variant='success'>Done</Badge>
              <Badge variant='info'>Live</Badge>
            </>
          ),
        },
      ],
    },
    {
      title: 'Selected-value chip colour',
      detail: 'Ruled 22 Dec: info.',
      activeColor: true,
      options: [
        { label: 'info (ruled)', preview: <Badge variant='info'>Priya</Badge> },
        { label: 'secondary', preview: <Badge variant='secondary'>Priya</Badge> },
        { label: 'default (coral)', preview: <Badge>Priya</Badge> },
      ],
    },
    {
      title: 'B. Unread count colour',
      detail: 'Open in the notes. Sites currently use the stock default.',
      activeColor: true,
      options: [
        { label: 'Stock default (now)', preview: <Badge>12</Badge> },
        {
          label: 'Sidebar fill',
          preview: <Badge className='bg-sidebar-primary text-sidebar-primary-foreground'>12</Badge>,
        },
        { label: 'Success green', preview: <Badge variant='success'>12</Badge> },
      ],
    },
    {
      title: 'A small size',
      detail: 'For the hand-made 16px pills. Proposed for later; not added.',
      options: [
        { label: 'No sm (now)', preview: <Badge variant='secondary'>Read only</Badge> },
        {
          label: 'sm: h-4 px-1.5 text-[10px]',
          preview: (
            <Badge variant='secondary' className='h-4 px-1.5 text-[10px]'>
              Read only
            </Badge>
          ),
        },
      ],
    },
  ],
  tokens: BADGE_TOKENS,
};
