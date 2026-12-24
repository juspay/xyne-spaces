import type { ReactElement, ReactNode } from 'react';
import { Kbd, KbdGroup } from '@xyne/ui/components/kbd';
import { ArrowUpIcon } from 'lucide-react';
import { DECISIONS, KBD_TOKENS } from '../playgrounds/KbdPlayground';
import type { ComponentStory, DecisionRef, StoryGroup } from './types';

/**
 * Kbd story. "Before" draws each key look with the exact classes it had before the migration
 * (copied from the plan on the playground page and the commits); "now" is the real @xyne/ui Kbd:
 * `default` where the key is the content, `ghost` where it annotates a label.
 */

const OldKey = ({ cls, children }: { cls: string; children: ReactNode }): ReactElement => (
  <kbd className={cls}>{children}</kbd>
);

/** An annotation on a label, drawn on a surface so the colour context is the real one. */
const OnTooltip = ({ children }: { children: ReactNode }): ReactElement => (
  <span
    data-slot='tooltip-content'
    className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
  >
    {children}
  </span>
);
const OnRow = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='flex w-52 items-center justify-between rounded-md px-2 py-1.5 text-sm text-foreground'>
    {children}
  </span>
);
const Stack = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='flex flex-col items-start gap-3'>{children}</div>
);

const D = (id: string, note: string, state: DecisionRef['state'] = 'ruled'): DecisionRef => ({
  id,
  note,
  state,
});

const D_VARIANTS = D(
  'K-variants',
  'Ruled 15 Dec: Kbd has two variants by role. Ghost annotates a label (tooltips, menu rows, buttons); default is for keys that are the content.',
);
const K1 = D(
  'K1',
  'Open: --accent equals --muted in Classic and Midnight, so a stock Kbd on a highlighted row loses its box. Which row token to use is the user’s call.',
  'open',
);
const K3 = D(
  'K3',
  'Open: Inter (stock) or Geist Mono for key caps. Recommended: Inter; Geist Mono draws the command symbol with a fallback glyph.',
  'open',
);
const K4 = D(
  'K4',
  'Recommended, not recorded as ruled: flat keycaps; raised only through a dashboard className.',
  'open',
);

const GROUPS: readonly StoryGroup[] = [
  // ---- Annotations: ghost ----
  {
    id: 'hint',
    name: 'Dim text (ShortcutHint)',
    category: 'Annotations (ghost)',
    sites: '32 sites, 43 uses',
    where: ['components/ui/ShortcutHint.tsx', 'also inside ShortcutTooltip'],
    mapping: "<Kbd variant='ghost' aria-hidden>",
    kind: 'look',
    what: 'The dim text is now a Kbd element with the same look: it inherits size, weight and colour at 60% opacity and uses tabular numbers.',
    why: 'Ghost was added to the package on 15 Dec so ShortcutHint could keep its dim look and still be a real key element. Exception: the Preferences sentence "Press the shortcut to hide it" uses default because the key is the content.',
    decision: D_VARIANTS,
    before: (
      <Stack>
        <OnTooltip>
          Search <span className='tabular-nums opacity-60'>⌘K</span>
        </OnTooltip>
        <OnRow>
          Inbox <span className='tabular-nums opacity-60'>⌘K</span>
        </OnRow>
      </Stack>
    ),
    now: (
      <Stack>
        <OnTooltip>
          Search <Kbd variant='ghost'>⌘K</Kbd>
        </OnTooltip>
        <OnRow>
          Inbox <Kbd variant='ghost'>⌘K</Kbd>
        </OnRow>
      </Stack>
    ),
  },
  {
    id: 'canvas',
    name: 'Canvas menu chip',
    category: 'Annotations (ghost)',
    sites: 1,
    where: ['CanvasLinkActions:32 via .canvas-link-menu-key (global.css)'],
    mapping: "<Kbd variant='ghost'>; delete the .canvas-link-menu-key rule",
    kind: 'look',
    what: 'The small grey chip behind the shortcut is gone; it is now dim text like the other menu hints.',
    why: 'Ghost is for shortcut annotations in menu rows (ruled 15 Dec). The old global CSS rule was deleted.',
    decision: D_VARIANTS,
    before: (
      <OnRow>
        Open in canvas
        <OldKey cls='rounded bg-muted px-[0.3rem] py-[0.05rem] text-[0.7rem] tracking-[0.02em] text-muted-foreground'>
          ⌘↵
        </OldKey>
      </OnRow>
    ),
    now: (
      <OnRow>
        Open in canvas <Kbd variant='ghost'>⌘↵</Kbd>
      </OnRow>
    ),
  },
  {
    id: 'dim-mono',
    name: 'Dim mono text',
    category: 'Annotations (ghost)',
    sites: 2,
    where: ['TicketHeader:621-632 (Previous ticket K, Next ticket J)'],
    mapping: "<Kbd variant='ghost'>",
    kind: 'look',
    what: 'The monospace dim letter now uses the body font like every other hint.',
    why: 'Ghost for menu-row annotations (ruled 15 Dec). The notes record no separate reason for dropping the mono font; Inter versus Geist Mono is still open (K3).',
    decision: K3,
    before: (
      <OnRow>
        Previous ticket
        <OldKey cls='font-mono text-[11px] font-medium text-muted-foreground/70'>K</OldKey>
      </OnRow>
    ),
    now: (
      <OnRow>
        Previous ticket <Kbd variant='ghost'>K</Kbd>
      </OnRow>
    ),
  },
  {
    id: 'desk-tooltip',
    name: 'Desk tooltip cap',
    category: 'Annotations (ghost)',
    sites: 2,
    where: ['SupportScreen:6175, :6202'],
    mapping: "<Kbd variant='ghost'>",
    kind: 'look',
    what: 'The boxed mono cap in the tooltip is dim text that takes the tooltip’s colour at 60%.',
    why: 'Ghost for tooltip annotations (ruled 15 Dec).',
    decision: D_VARIANTS,
    before: (
      <OnTooltip>
        Reply
        <OldKey cls='rounded border border-background/20 bg-background/15 px-1 py-px font-mono text-[10px] uppercase'>
          r
        </OldKey>
      </OnTooltip>
    ),
    now: (
      <OnTooltip>
        Reply <Kbd variant='ghost'>R</Kbd>
      </OnTooltip>
    ),
  },
  {
    id: 'recording',
    name: 'Caps on the primary button',
    category: 'Annotations (ghost)',
    sites: 3,
    where: ['RecordingControlsOverlay:65'],
    mapping: "<Kbd variant='ghost'>, no className",
    kind: 'look',
    what: 'Three separate square caps on the Stop button became one dim text hint.',
    why: 'Ghost for button annotations (ruled 15 Dec); it takes primary-foreground at 60%. The Preferences and Recording rows are the exceptions to "one Kbd per combo" in the plan.',
    decision: D_VARIANTS,
    before: (
      <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
        Stop
        <span className='flex gap-1'>
          {['⌘', '⌥', 'X'].map(c => (
            <kbd
              key={c}
              className='flex size-5 items-center justify-center rounded-md border border-primary-foreground/20 bg-primary-foreground/10 font-mono text-[10px] font-semibold text-primary-foreground/80'
            >
              {c}
            </kbd>
          ))}
        </span>
      </span>
    ),
    now: (
      <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
        Stop <Kbd variant='ghost'>⌘⌥X</Kbd>
      </span>
    ),
  },

  // ---- Key caps: default ----
  {
    id: 'muted-chip',
    name: 'Muted bordered chip',
    category: 'Key caps (default)',
    sites: 12,
    where: ['SdlcHubSwitcher:17', 'InAppBrowser/TabSwitcher:33', 'StartPage:117', 'AddressBar:328'],
    mapping: '<Kbd>; arrows in a <KbdGroup>',
    kind: 'look',
    what: 'The chip is now the package look: 20px high, 4px corners, 12px text, muted fill with a border.',
    why: 'The local Key components were deleted in favour of the package Kbd (plan batch 1). No separate visual ruling recorded.',
    decision: D_VARIANTS,
    before: (
      <OldKey cls='rounded border border-border bg-muted px-1.5 py-px font-sans text-[11px] text-muted-foreground'>
        ⌘K
      </OldKey>
    ),
    now: <Kbd>⌘K</Kbd>,
  },
  {
    id: 'small-chips',
    name: 'Small chips: slash, composer, explorer, Tab',
    category: 'Key caps (default)',
    sites: 7,
    where: [
      'CommandSelector:123',
      'ComposerMenus:518',
      'SdlcFolderPage:842 (4 uses)',
      'ChatInput:1614',
    ],
    mapping: '<Kbd>',
    kind: 'look',
    what: 'Four near-identical bordered chips (10 to 11px text, different paddings) became one 20px chip.',
    why: 'Consistency inside one component: one key look per role. No separate ruling recorded.',
    decision: D_VARIANTS,
    before: (
      <div className='flex items-center gap-2'>
        <OldKey cls='rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[10px]'>
          /
        </OldKey>
        <OldKey cls='rounded border border-border/80 bg-muted px-1 font-sans text-[11px]'>↵</OldKey>
        <OldKey cls='inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted/50 px-1 font-sans text-[11px] text-muted-foreground'>
          E
        </OldKey>
        <OldKey cls='rounded border border-border px-1 font-sans text-[11px] leading-4'>Tab</OldKey>
      </div>
    ),
    now: (
      <div className='flex items-center gap-2'>
        <Kbd>/</Kbd>
        <Kbd>↵</Kbd>
        <Kbd>E</Kbd>
        <Kbd>Tab</Kbd>
      </div>
    ),
  },
  {
    id: 'palette',
    name: 'Palette square',
    category: 'Key caps (default)',
    sites: 5,
    where: ['ChannelCommandMenu:6039 (spans)'],
    mapping: '<KbdGroup><Kbd>…</Kbd></KbdGroup>',
    kind: 'look',
    what: 'Hand-drawn rounded squares (arrows and a combo) are Kbd chips in a group.',
    why: 'Plan batch 3 (drawn spans); the arrows stay one Kbd per key, an exception to one per combo.',
    decision: D_VARIANTS,
    before: (
      <div className='flex items-center gap-1 text-muted-foreground'>
        <span className='rounded-lg bg-muted p-1'>
          <ArrowUpIcon size={10} />
        </span>
        <span className='flex items-center rounded-lg bg-muted px-1.5 py-1 leading-none'>⌥↵</span>
      </div>
    ),
    now: (
      <KbdGroup>
        <Kbd>
          <ArrowUpIcon />
        </Kbd>
        <Kbd>⌥↵</Kbd>
      </KbdGroup>
    ),
  },
  {
    id: 'prefs',
    name: 'Preferences keycap',
    category: 'Key caps (default)',
    sites: 8,
    where: ['Preferences:186 KeyCap (lines 919, 927, 1947)'],
    mapping: '<Kbd> per key in the sentence',
    kind: 'look',
    what: 'White bordered caps with a foreground colour became muted chips, one Kbd per key. The "Press the shortcut to hide or show it" sentence, dim text before, now uses default.',
    why: 'Plan batch 1; the key is the content in these sentences, so default, not ghost (ruled 15 Dec).',
    decision: D_VARIANTS,
    before: (
      <span className='flex items-center gap-1 text-sm text-foreground'>
        Use
        {['Shift', '⌘', 'Enter'].map(c => (
          <kbd
            key={c}
            className='inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 align-middle text-[11px] leading-none font-medium text-foreground'
          >
            {c}
          </kbd>
        ))}
      </span>
    ),
    now: (
      <span className='flex items-center gap-1 text-sm text-foreground'>
        Use <Kbd>Shift</Kbd> <Kbd>⌘</Kbd> <Kbd>Enter</Kbd>
      </span>
    ),
  },
  {
    id: 'save-cap',
    name: 'Raised save cap',
    category: 'Key caps (default)',
    sites: 1,
    where: ['TicketDetails:4819 ("⌘↵ to save")'],
    mapping: "<Kbd>{formatShortcut('mod+enter', isMac)}</Kbd>",
    kind: 'look',
    what: 'The white mono cap is a flat muted chip. It no longer hard-codes the command symbol: Windows shows Ctrl.',
    why: 'Plan batch 3. Flat versus raised is open (K4).',
    decision: K4,
    before: (
      <OldKey cls='rounded-[5px] border border-border bg-background px-[5px] py-0.5 font-mono text-[11px] font-medium'>
        ⌘↵
      </OldKey>
    ),
    now: <Kbd>⌘↵</Kbd>,
  },
  {
    id: 'bare',
    name: 'Bare <kbd> and guide chips',
    category: 'Key caps (default)',
    sites: '2 bare, plus FeatureCard and UserGuide chips',
    where: ['SchemaJsonEditor:112', 'FeatureCard:54', 'UserGuideScreen:121'],
    mapping: '<Kbd>{formatShortcut(…)}</Kbd>',
    kind: 'look',
    what: 'Unstyled or mono bordered keys ("Ctrl + Space", "Cmd/Ctrl + K") are chips with the platform shortcut text.',
    why: 'Plan batch 2 (raw kbd) and batch 1. No separate visual ruling recorded.',
    decision: D_VARIANTS,
    before: (
      <div className='flex items-center gap-2'>
        <kbd>Ctrl + Space</kbd>
        <OldKey cls='rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground'>
          Cmd/Ctrl + K
        </OldKey>
      </div>
    ),
    now: (
      <div className='flex items-center gap-2'>
        <Kbd>Ctrl Space</Kbd>
        <Kbd>⌘K</Kbd>
      </div>
    ),
  },
  {
    id: 'raised',
    name: 'Raised mono keycap (help modal)',
    category: 'Key caps (default)',
    sites: '~60 rows, plus the footer',
    where: ['ShortcutsHelpModal:111 and :132'],
    mapping: 'flat <Kbd>; raised only via a dashboard className',
    kind: 'undecided',
    what: 'The white raised keycaps with a shadow are flat muted chips for now.',
    why: 'Whether the help modal keeps its raised look is open (K4); the plan recommends flat with a className if raised is wanted.',
    decision: K4,
    before: (
      <OldKey cls='inline-flex min-w-[28px] items-center justify-center rounded-md border border-border bg-background px-2 py-1 font-mono text-xs font-medium text-foreground shadow-xs'>
        ⌘
      </OldKey>
    ),
    now: <Kbd>⌘</Kbd>,
  },
  {
    id: 'meet',
    name: 'Tiny cap on the active row',
    category: 'Key caps (default)',
    sites: 1,
    where: ['XyneCalendarMeetWith:252'],
    mapping: '<Kbd>; loses its box on bg-accent',
    kind: 'undecided',
    what: 'The tiny bordered cap on a highlighted row fades: its muted fill matches the row.',
    why: 'In Classic and Midnight --accent equals --muted. The row token is the user’s call (K1); shown as it lands.',
    decision: K1,
    before: (
      <span className='flex w-52 items-center justify-between rounded-md bg-accent px-2 py-1.5 text-sm'>
        Priya
        <OldKey cls='shrink-0 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground'>
          ↵
        </OldKey>
      </span>
    ),
    now: (
      <span className='flex w-52 items-center justify-between rounded-md bg-accent px-2 py-1.5 text-sm'>
        Priya <Kbd>↵</Kbd>
      </span>
    ),
  },
];

export const KBD_STORY: ComponentStory = {
  id: 'kbd',
  status: 'migrated',
  summary:
    'Every key cap now draws the @xyne/ui Kbd: ghost for shortcut annotations, default for keys that are the content.',
  artifact: 'https://claude.ai/artifact/VtTfNt2zsztaRbWXEMupwg',
  groups: GROUPS,
  behaviour: [
    {
      id: 'platform',
      title: 'Shortcut text follows the platform',
      before: 'The save cap hard-coded the command symbol; some guide chips wrote "Cmd/Ctrl + K".',
      now: 'The text comes from formatShortcut, so Mac shows the command symbol and Windows shows Ctrl.',
      why: 'Plan batch 3: one source for shortcut text.',
    },
    {
      id: 'canvas-css',
      title: 'Global CSS rule removed',
      before: 'The canvas menu chip was styled by .canvas-link-menu-key in global.css.',
      now: 'The rule is deleted; the Kbd ghost variant draws it.',
      why: 'The package is the single source of the look.',
    },
    {
      id: 'tooltip-chip',
      title: 'Default chip inside a tooltip',
      before: 'No stock chip existed in tooltips.',
      now: 'A default Kbd inside a tooltip turns transparent with a translucent background fill and the tooltip text colour.',
      why: 'Stock package behaviour; how it looks in Midnight is open (decision 5 on the playground page).',
    },
  ],
  decisions: DECISIONS,
  tokens: KBD_TOKENS,
};
