import { Badge } from '@xyne/ui/components/badge';
import { Button } from '@xyne/ui/components/button';
import { XIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { BADGE_TOKENS, DashBadge } from '../playgrounds/BadgePlayground';
import type { ComponentStory, DecisionRef, StoryGroup } from './types';

const NOTION_ROW = 'flex flex-wrap items-center gap-2';

const D_DESTRUCTIVE: DecisionRef = {
  id: 'destructive',
  note: 'Failed statuses take the stock destructive tint, not a solid red, and there is no separate error variant. Ruled 22 Dec, done in B7.',
  state: 'ruled',
};
const D_TONES: DecisionRef = {
  id: 'tones',
  note: 'Option A: success and info are soft tints in the package, on the status tokens, like destructive. Ruled 21 Dec, added in B0.',
  state: 'ruled',
};
const D_CHIP: DecisionRef = {
  id: 'chip-colour',
  note: 'The removable selection chips use the package info variant. Ruled 22 Dec ("use info"), done in B8.',
  state: 'ruled',
};
const D_B: DecisionRef = {
  id: 'unread-count',
  note: 'Unread counts take the stock default (coral) everywhere, the command menu included. Ruled 23 Dec: option A, accept coral (Finalise page, badge1). The white-on-coral contrast stays as it was before (ruled 22 Dec).',
  state: 'ruled',
};
const D_HEIGHT: DecisionRef = {
  id: 'height',
  note: 'Height: the package 20px instead of the old 22px. Ruled 21 Dec: stock 20px, no 16px size.',
  state: 'ruled',
};
const D_SMALL: DecisionRef = {
  id: 'small',
  note: 'No small size: the 10px and 16px pills take the stock 20px. Ruled 21 Dec.',
  state: 'ruled',
};
const D_SUPPORT: DecisionRef = {
  id: 'support-source',
  note: 'The support source badge keeps its palette classes over the package Badge. Ruled 22 Dec ("they keep their tokens").',
  state: 'ruled',
};
const D_CALL: DecisionRef = {
  id: 'call-count',
  note: 'The call button count takes the package secondary: it sits on a coral button, so it is the one count that is not coral. Ruled 21 Dec.',
  state: 'ruled',
};
const D_DATE: DecisionRef = {
  id: 'date-separator',
  note: 'Date separator: option A, outline plus bg-background at the call site. Ruled 21 Dec.',
  state: 'ruled',
};
const D_KEYBOARD: DecisionRef = {
  id: 'keyboard',
  note: 'The AddChannelForm tag becomes a real button, with its analytics attributes kept. Ruled 21 Dec.',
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
    sites: 8,
    where: [
      'BoardConfigCopyScreen.tsx:379',
      'BoardRolesConfigScreen.tsx:505',
      'AuditTab.tsx:189',
      'RequestsTab.tsx:791',
      'ScheduledTab.tsx:267',
      'AdminTable.tsx:40',
      'CallsTab.tsx:348',
      'ClawSettingsScreen.tsx:198',
    ],
    before: <DashBadge variant='secondary'>Admin</DashBadge>,
    now: <Badge variant='secondary'>Admin</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'Same grey pill, now 20px tall instead of 22px. No call-site change.',
    why: 'The package Badge is h-5; the 20px height was accepted on 21 Dec (decision 6).',
    decision: D_HEIGHT,
  },
  {
    id: 'neutral-outline',
    name: 'Neutral label, outline',
    category: 'Labels',
    sites: 6,
    where: [
      'DuplicateTicketsBanner.tsx:131',
      'KnowledgeTab.tsx:181',
      'KnowledgeTab.tsx:226',
      'PromptVersionHistory.tsx:44',
      'SettingsScreen.tsx:633',
      'UsageTables.tsx:473',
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
    why: 'Package height (decision 6, ruled 21 Dec).',
    decision: D_HEIGHT,
  },
  {
    id: 'date-pill',
    name: 'Date pill, outline on background',
    category: 'Labels',
    sites: 1,
    where: ['DatePill.tsx:81'],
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
    what: 'Same pill, 20px tall instead of 22px. It keeps its opaque bg-background so messages do not show through while it floats.',
    why: 'Ruled 21 Dec, option A: outline plus bg-background at the call site, with the stock 20px height.',
    decision: D_DATE,
  },
  {
    id: 'mono',
    name: 'Mono id, secondary',
    category: 'Labels',
    sites: 1,
    where: ['ScheduledTab.tsx:262'],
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
    why: 'Package height (decision 6, ruled 21 Dec).',
    decision: D_HEIGHT,
  },
  {
    id: 'tiny',
    name: 'Tiny neutral label, 10px',
    category: 'Sizes',
    sites: 1,
    where: ['McpV2.tsx:147 ("OAuth")'],
    before: (
      <DashBadge variant='secondary' className='px-1.5 py-0 text-[10px] leading-tight'>
        OAuth
      </DashBadge>
    ),
    now: <Badge variant='secondary'>OAuth</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'The 10px text and tight padding were dropped: the site now draws the stock 12px label in a 20px pill, no site classes.',
    why: 'Ruled 21 Dec: small badges take the stock 20px and the package gets no 16px size.',
    decision: D_SMALL,
  },
  {
    id: 'palette-status',
    name: 'Palette status (support source)',
    category: 'Status',
    sites: 1,
    where: ['SupportScreen.tsx:3316 (Call, Mailbox, Slack, Social, App and more)'],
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
    what: 'Same palette colours per source, but the 10px text and tight padding are gone and the pill is 20px tall.',
    why: 'Ruled 22 Dec ("they keep their tokens"): the site keeps its palette classes over the package Badge. They are not theme tokens and stay light in Midnight, as before.',
    decision: D_SUPPORT,
  },
  {
    id: 'status-map',
    name: 'Status map',
    category: 'Status',
    sites: 10,
    where: [
      'NotionMigration.tsx:295',
      'ScheduledTab.tsx:294',
      'CallsTab.tsx:353',
      'CallsTab.tsx:369',
      'SeriesTab.tsx:179',
      'RCASidebar.tsx:91',
      'RCASidebar.tsx:120',
      'ClawSettingsScreen.tsx:193 (Default)',
      'PromptVersionHistory.tsx:73 (Active)',
      'KnowledgeTab.tsx:196 (scope)',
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
    what: 'Solid fills became soft tints: green success, blue info (was blue-600), red destructive. Text is the status colour, not white. Grey draft and paused statuses stay secondary or outline.',
    why: "Ruled 21 Dec, option A: success and info are package tints on the status tokens, matching the stock destructive. Token values stay as they were before the migration (ruled 23 Dec), so the tints' contrast is out of scope.",
    decision: D_TONES,
  },
  {
    id: 'failed',
    name: 'Failed status',
    category: 'Status',
    sites: 1,
    where: ['ClawSettingsScreen.tsx:199 (Invalid key)'],
    before: <DashBadge variant='destructive'>Failed</DashBadge>,
    now: <Badge variant='destructive'>Failed</Badge>,
    kind: 'look',
    mapping: "variant='destructive'",
    what: 'Solid red with white text became the stock red tint with red text. The failed rows of the Notion migration and the call summary take the same variant, inside the status map.',
    why: 'Ruled 22 Dec: failed statuses use the stock destructive, and the package error tint was removed in B7. The tint reads at about 3.0:1 in Classic and 2.9:1 in Midnight on the Notion row, below 4.5:1; the contrast flag was closed 23 Dec (token values stay).',
    decision: D_DESTRUCTIVE,
  },
  {
    id: 'connected',
    name: 'Connected, success with a dot',
    category: 'Status',
    sites: 2,
    where: ['ClawSettingsScreen.tsx:201', 'LocalHarnessSection.tsx:95'],
    before: (
      <DashBadge variant='success' className='gap-1'>
        <span className='size-1.5 rounded-full bg-white' />
        Connected
      </DashBadge>
    ),
    now: (
      <Badge variant='success'>
        <span className='size-1.5 rounded-full bg-current' />
        Connected
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='success' + a bg-current dot",
    what: 'Solid #57AB02 green became the green tint; the dot takes the text colour instead of white.',
    why: 'Success moved onto --status-success (ruled 21 Dec, option A).',
    decision: D_TONES,
  },
  {
    id: 'sidebar-count',
    name: 'Unread count, sidebar',
    category: 'Counts',
    sites: 7,
    where: [
      'ChannelItemV2.tsx:245',
      'ChatDirectory.tsx:1323',
      'ChatDirectory.tsx:1403',
      'ChatDirectory.tsx:1522',
      'ChatDirectory.tsx:1659',
      'SortableSection.tsx:116',
      'SidebarItem.tsx:108',
    ],
    before: (
      <DashBadge className='h-[18px] border border-sidebar-accent-ring bg-sidebar-primary px-1.5 font-mono text-sidebar-primary-foreground'>
        12
      </DashBadge>
    ),
    now: <Badge>12</Badge>,
    kind: 'look',
    mapping: '<Badge>',
    what: 'The mono font, 18px height and the faint ring were dropped: it is the stock default pill, 20px tall. The fill is the same coral (--primary and --sidebar-primary are both #fd6b6b).',
    why: 'Ruled 23 Dec (B, option A): one coral count everywhere. White text on the coral reads 2.77:1, as it did before (ruled 22 Dec).',
    decision: D_B,
  },
  {
    id: 'palette-count',
    name: 'Unread count, command menu',
    category: 'Counts',
    sites: 1,
    where: ['ChannelCommandMenu.tsx:325'],
    before: (
      <DashBadge variant='success' className='px-1.5 py-0 font-mono text-xs'>
        4
      </DashBadge>
    ),
    now: <Badge>4</Badge>,
    kind: 'look',
    mapping: '<Badge>',
    what: 'Green count (#57AB02) became the default coral count, the same as the sidebar. This is the one count that changed colour.',
    why: 'Ruled 23 Dec (B, option A): accept coral, one count colour everywhere. White on coral reads 2.77:1, against 2.90:1 for the old green.',
    decision: D_B,
  },
  {
    id: 'call-count',
    name: 'Active calls count',
    category: 'Counts',
    sites: 1,
    where: ['CallTriggerModal.tsx:154'],
    before: <DashBadge className='bg-background text-primary'>3</DashBadge>,
    now: <Badge variant='secondary'>3</Badge>,
    kind: 'look',
    mapping: "variant='secondary'",
    what: 'Coral text on the background became the grey secondary pill.',
    why: 'Ruled 21 Dec ("use secondary for call button count"): it sits on a coral button, so it is the one count that is not coral.',
    decision: D_CALL,
  },
  {
    id: 'chip',
    name: 'Selected-value chip with remove',
    category: 'Chips',
    sites: 5,
    where: [
      'ForwardMessageModal.tsx:1057',
      'SearchUser.tsx:189',
      'SearchChannel.tsx:171',
      'SearchUserGroups.tsx:144',
      'Preferences.tsx:337',
    ],
    before: (
      <DashBadge variant='primary' className='flex items-center gap-1.5 pr-1'>
        <span className='text-xs'>Priya</span>
        <button
          type='button'
          aria-label='Remove Priya'
          className='rounded-full p-0.5 transition-colors'
        >
          <XIcon className='size-3' />
        </button>
      </DashBadge>
    ),
    now: (
      <Badge variant='info' className='flex items-center gap-1.5 pr-1'>
        <span className='text-xs'>Priya</span>
        <Button size='icon-xs' variant='ghost' aria-label='Remove Priya' className='rounded-full'>
          <XIcon className='size-3' />
        </Button>
      </Badge>
    ),
    kind: 'look',
    mapping: "variant='info' + a package ghost icon Button",
    what: 'Solid blue (blue-600) with white text became the soft blue info tint. The × is now the package ghost icon Button instead of a bare button.',
    why: 'Ruled 22 Dec ("use info"), done in B8. Text on the chip measures 4.3 to 4.5:1 in Classic and 4.7 to 5.8:1 in Midnight; the contrast flag was closed 23 Dec (token values stay).',
    decision: D_CHIP,
  },
  {
    id: 'clickable',
    name: 'Clickable tag with remove',
    category: 'Chips',
    sites: 1,
    where: ['AddChannelForm.tsx:1744'],
    before: (
      <DashBadge
        variant='secondary'
        className='cursor-pointer transition-colors hover:bg-secondary/80'
      >
        design
        <span className='ml-1 text-xs'>×</span>
      </DashBadge>
    ),
    now: (
      <Badge
        render={props => <button type='button' {...props} />}
        variant='secondary'
        className='cursor-pointer hover:bg-secondary/80'
      >
        design
        <span className='ml-1 text-xs'>×</span>
      </Badge>
    ),
    kind: 'logic',
    mapping: "render={<button type='button' />} variant='secondary'",
    what: 'Looks the same (20px tall). The whole tag was a clickable span with no keyboard access; it is now a real button, so Tab and Enter remove it.',
    why: 'Ruled 21 Dec: the tag becomes a real button, with the onClick and the data-track attributes kept on it.',
    decision: D_KEYBOARD,
  },
];

export const BADGE_STORY: ComponentStory = {
  id: 'badge',
  status: 'migrated',
  summary:
    'All 46 Badge sites in 32 files are on the package Badge (the old ui/Badge file is deleted): pills are 20px, statuses are soft tints on the status tokens (success, info, the stock destructive), removable chips are info, and unread counts are the stock coral. Nothing is open.',
  artifact: 'https://claude.ai/artifact/324pD4PSZ3ptJayc3ke8ZG',
  groups,
  behaviour: [
    {
      id: 'tag-button',
      title: 'The topic tag is a real button',
      before:
        'AddChannelForm tag was a Badge span with onClick and the data-track attributes; no keyboard access.',
      now: 'The Badge renders as a button (render prop) and carries the onClick and the data-track attributes, so Tab and Enter remove the tag.',
      why: 'Ruled 21 Dec: the tag becomes a real button and the analytics are kept.',
    },
    {
      id: 'chip-remove',
      title: 'Chip × is the package ghost Button',
      before:
        'The four picker and keyword chips had a bare button inside the Badge (rounded-full p-0.5) with its data-track and data-ph attributes.',
      now: 'The × is the package ghost icon Button (icon-xs, rounded-full) with the same aria-label and data-track and data-ph attributes.',
      why: 'Moved with the chips in B3 (and onto the info variant in B8). The tracking attributes did not change.',
    },
  ],
  decisions: [
    {
      title: 'Destructive: solid or tinted',
      detail: 'Ruled 22 Dec: the stock tint, no error variant.',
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
      detail: 'Ruled 21 Dec, option A: success and info are package variants on the status tokens.',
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
      detail: 'Ruled 23 Dec, option A: accept coral everywhere (Finalise page, badge1).',
      activeColor: true,
      options: [
        { label: 'Stock default (ruled)', preview: <Badge>12</Badge> },
        {
          label: 'Sidebar fill (same coral)',
          preview: <Badge className='bg-sidebar-primary text-sidebar-primary-foreground'>12</Badge>,
        },
        { label: 'Success green (⌘K before)', preview: <Badge variant='success'>12</Badge> },
      ],
    },
    {
      title: 'A small size',
      detail: 'Ruled 21 Dec: stock 20px, no 16px size added.',
      options: [
        { label: 'No sm (ruled)', preview: <Badge variant='secondary'>Read only</Badge> },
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
  migration: {
    from: 'The dashboard ui/Badge: a 22px Radix Slot cva pill with its own variants',
    to: '@xyne/ui/components/badge',
    removed: [
      'apps/dashboard/src/components/ui/Badge (deleted, no wrapper left)',
      'the unused ChipList in detailTabUtils',
    ],
    note: 'Sites import the package Badge directly. The old primary (blue-600), success (#57AB02) and solid destructive became the package info and success tints and the stock destructive.',
  },
};
