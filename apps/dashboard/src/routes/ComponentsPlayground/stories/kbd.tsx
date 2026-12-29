import type { ReactElement, ReactNode } from 'react';
import { Kbd, KbdGroup } from '@xyne/ui/components/kbd';
import { ArrowUp } from '@xyne/icons';
import { KBD_TOKENS } from '../playgrounds/KbdPlayground';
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
const KBD1 = D(
  'kbd1',
  'Ruled (kbd1 = A): the Meet with chip keeps the page background fill through one class, as before.',
);
const KBD2 = D(
  'kbd2',
  'Ruled (kbd2 = A): the shortcuts help modal takes the muted bordered chip in place of raised white mono caps.',
);
const KBD3 = D(
  'kbd3',
  'Ruled (kbd3 = A): Preferences caps take the muted bordered chip, one Kbd per key.',
);
const KBD4 = D(
  'kbd4',
  'Ruled 23 Dec (kbd4 = B): guide cards keep the typed text "Cmd/Ctrl + K" on every platform, drawn with the package Kbd.',
);
const KBD5 = D(
  'kbd5',
  'Ruled (kbd5 = A): palette footer chips gain a border and the ticket save cap is the standard chip.',
);
const KBD6 = D(
  'kbd6',
  'Ruled (kbd6 = A): canvas link menu keys are dim text, the grey chip and its CSS rule are gone.',
);
const KBD7 = D(
  'kbd7',
  'Ruled (kbd7 = A): ticket K / J keys are dim text in the tooltips and the ticket menu.',
);
const KBD8 = D(
  'kbd8',
  'Ruled (kbd8 = A): the start-recording overlay shows one dim hint in place of three boxed caps.',
);
const KBD9 = D(
  'kbd9',
  'Ruled (kbd9 = A): the four re-shot hint sites (message tooltip, message menu, thread close, SDLC cut) look the same.',
);

const GROUPS: readonly StoryGroup[] = [
  // ---- Annotations: ghost ----
  {
    id: 'hint',
    name: 'Dim text (ShortcutHint)',
    category: 'Annotations (ghost)',
    sites: '31 uses in 15 files, plus every ShortcutTooltip',
    where: [
      'components/ui/ShortcutHint.tsx',
      'ui/ShortcutTooltip.tsx',
      'Settings:294, :427',
      'SdlcFileList:962-1101 (menu rows) and :1650',
      'HoverActionsToolbar:437, :527, :843',
      'AppSidebar:606, :674',
      'CallControls:460, :541',
    ],
    mapping:
      "<Kbd variant='ghost' aria-hidden>; <ShortcutHint variant='default'> where the key is the content",
    kind: 'none',
    what: 'Nothing visible: the dim text is now a Kbd element that inherits size, weight and colour at 60% opacity with tabular numbers, as before. ShortcutHint takes a variant prop; the call, voice input and title buttons also carry aria-keyshortcuts.',
    why: 'Ghost was added to the package on 15 Dec so ShortcutHint could keep its dim look and still be a real key element. Exception: the Preferences sentence "Press the shortcut to hide it" is a default chip (OverlaysAndWidgetsSection:91) because the key is the content. The four hint sites that were shot late look the same (kbd9).',
    decision: KBD9,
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
    where: ['CanvasLinkActions:33'],
    mapping:
      "<Kbd variant='ghost' className='ml-auto text-xs'>; the .canvas-link-menu-key rule is deleted",
    kind: 'look',
    what: 'The small grey chip behind the shortcut is gone; it is now dim text on the right, like the other menu hints.',
    why: 'Ghost is for shortcut annotations in menu rows (ruled 15 Dec); the canvas menu was accepted on the Finalise page (kbd6). The old global CSS rule was deleted.',
    decision: KBD6,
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
    where: ['TicketHeader:541 (Previous ticket K, Next ticket J rows)'],
    mapping: "<Kbd variant='ghost' className='text-xs'>",
    kind: 'look',
    what: 'The monospace dim letter now uses the body font at 12px like every other hint.',
    why: 'Ghost for menu-row annotations (ruled 15 Dec); K and J accepted on the Finalise page (kbd7). The default key font stays Inter (D3).',
    decision: KBD7,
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
    where: ['SupportScreen:6193, :6219'],
    mapping: "<Kbd variant='ghost'>",
    kind: 'look',
    what: 'The boxed mono cap in the tooltip is dim text that takes the tooltip’s colour at 60%.',
    why: 'Ghost for tooltip annotations (ruled 15 Dec); accepted on the Finalise page (kbd7).',
    decision: KBD7,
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
    name: 'Caps on the start-recording button',
    category: 'Annotations (ghost)',
    sites: 1,
    where: ['RecordingControlsOverlay:65'],
    mapping:
      "<Kbd variant='ghost' className='ml-1 hidden text-xs text-primary-foreground sm:inline-flex'>{formatShortcut('mod+alt+x')}</Kbd>",
    kind: 'look',
    what: 'Three separate square caps on the Start recording button became one dim ⌘⌥X.',
    why: 'Ghost for button annotations (ruled 15 Dec); accepted on the Finalise page (kbd8). It takes primary-foreground at 60%, and the text comes from formatShortcut so Windows shows Ctrl Alt X.',
    decision: KBD8,
    before: (
      <span className='inline-flex h-9 items-center gap-2.5 whitespace-nowrap rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground'>
        Start recording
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
      <span className='inline-flex h-9 items-center gap-2.5 whitespace-nowrap rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground'>
        Start recording
        <Kbd variant='ghost' className='ml-1 text-xs text-primary-foreground'>
          ⌘⌥X
        </Kbd>
      </span>
    ),
  },

  // ---- Key caps: default ----
  {
    id: 'muted-chip',
    name: 'Muted bordered chip',
    category: 'Key caps (default)',
    sites: 14,
    where: [
      'SdlcHubSwitcher:72, :114-125',
      'InAppBrowser/TabSwitcher:175, :194-205',
      'StartPage:165',
      'AddressBar:328',
    ],
    mapping: '<Kbd>; arrows in a <KbdGroup>',
    kind: 'look',
    what: 'The chip is now the package look: 20px high, 4px corners, 12px text, muted fill with a border.',
    why: 'The local Key, StartKey and KeyCap components were deleted in favour of the package Kbd (batch 1, kbd-03). Default look ruled 15 Dec.',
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
    sites: 5,
    where: [
      'CommandSelector:124',
      'ComposerMenus:524',
      'SdlcFolderPage:853 (ExplorerKey, 4 uses)',
      'ChatInput:1629',
    ],
    mapping: '<Kbd>',
    kind: 'look',
    what: 'Four near-identical bordered chips (10 to 11px text, different paddings) became one 20px chip.',
    why: 'Consistency inside one component: one key look per role (batches 1 and 2, kbd-03 and kbd-04). Default look ruled 15 Dec.',
    decision: D_VARIANTS,
    before: (
      <div className='flex items-center gap-2'>
        <OldKey cls='rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[10px]'>
          /
        </OldKey>
        <OldKey cls='rounded border border-border/80 bg-muted px-1 font-sans text-[11px]'>
          Esc
        </OldKey>
        <OldKey cls='inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted/50 px-1 font-sans text-[11px] text-muted-foreground'>
          E
        </OldKey>
        <OldKey cls='rounded border border-border px-1 font-sans text-[11px] leading-4'>Tab</OldKey>
      </div>
    ),
    now: (
      <div className='flex items-center gap-2'>
        <Kbd>/</Kbd>
        <Kbd>Esc</Kbd>
        <Kbd>E</Kbd>
        <Kbd>Tab</Kbd>
      </div>
    ),
  },
  {
    id: 'palette',
    name: 'Palette square',
    category: 'Key caps (default)',
    sites: 8,
    where: [
      'ChannelCommandMenu:6010 (Ask AI /)',
      ':6047-6092 (Open, Navigate, Actions, Quick look, Close)',
    ],
    mapping: '<Kbd>; ↑ ↓ in a <KbdGroup>',
    kind: 'look',
    what: 'The hand-drawn rounded squares (no border) are 20px Kbd chips with a border; heights move by about a pixel. ↑ ↓ stay one Kbd per key in a group.',
    why: 'Batch 3 (drawn spans, kbd-05); accepted on the Finalise page (kbd5). The arrows are the exception to one Kbd per combo (D4).',
    decision: KBD5,
    before: (
      <div className='flex items-center gap-1 text-muted-foreground'>
        <span className='rounded-lg bg-muted p-1'>
          <ArrowUp size={10} />
        </span>
        <span className='flex items-center rounded-lg bg-muted px-1.5 py-1 leading-none'>⌥↵</span>
      </div>
    ),
    now: (
      <KbdGroup>
        <Kbd>
          <ArrowUp size={10} />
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
    where: ['Preferences:919, :927, :1934-1941'],
    mapping: '<Kbd> per key in the sentence',
    kind: 'look',
    what: 'White bordered caps with a foreground colour became muted chips, one Kbd per key. The "Press the shortcut to hide or show it" sentence, dim text before, now uses default.',
    why: 'Batch 1 (kbd-03); the key is the content in these sentences, so default, not ghost (ruled 15 Dec). Accepted on the Finalise page (kbd3).',
    decision: KBD3,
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
    where: ['TicketDetails:4851 ("⌘↵ to save")'],
    mapping: "<Kbd>{formatShortcut('mod+enter', isMac)}</Kbd>",
    kind: 'look',
    what: 'The white mono cap is a flat muted chip. It no longer hard-codes the command symbol: Windows shows Ctrl.',
    why: 'Batch 3 (kbd-05); accepted on the Finalise page (kbd5).',
    decision: KBD5,
    before: (
      <OldKey cls='rounded-[5px] border border-border bg-background px-[5px] py-0.5 font-mono text-[11px] font-medium'>
        ⌘↵
      </OldKey>
    ),
    now: <Kbd>⌘↵</Kbd>,
  },
  {
    id: 'bare',
    name: 'Bare <kbd> in the schema editor hint',
    category: 'Key caps (default)',
    sites: 1,
    where: ['SchemaJsonEditor:113-114 ("Ctrl + Space")'],
    mapping: '<Kbd>Ctrl</Kbd>+<Kbd>Space</Kbd>',
    kind: 'look',
    what: 'The two unstyled <kbd> keys in the hint sentence are muted bordered chips.',
    why: 'Batch 2 (raw <kbd>, kbd-04). Default look ruled 15 Dec.',
    decision: D_VARIANTS,
    before: (
      <span className='text-sm text-muted-foreground'>
        Press <kbd>Ctrl</kbd>+<kbd>Space</kbd>
      </span>
    ),
    now: (
      <span className='text-sm text-muted-foreground'>
        Press <Kbd>Ctrl</Kbd>+<Kbd>Space</Kbd>
      </span>
    ),
  },
  {
    id: 'guide',
    name: 'User guide shortcut chips',
    category: 'Key caps (default)',
    sites: 2,
    where: ['FeatureCard:54 (typed "Cmd/Ctrl + K" from features.ts)', 'UserGuideScreen:123'],
    mapping:
      '<Kbd>{shortcut}</Kbd> with the typed text; <Kbd>{shortcutLabel}</Kbd> on the intro chip',
    kind: 'look',
    what: 'The mono bordered chip is a muted bordered Kbd. The text stays as typed ("Cmd/Ctrl + K" on every platform), so only the chip look changes.',
    why: 'Batch 2 (kbd-04). Ruled 23 Dec (kbd4 = B): keep the typed text, because both Cmd K and Ctrl K open search, instead of formatting it per platform.',
    decision: KBD4,
    before: (
      <OldKey cls='rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground'>
        Cmd/Ctrl + K
      </OldKey>
    ),
    now: <Kbd>Cmd/Ctrl + K</Kbd>,
  },
  {
    id: 'raised',
    name: 'Raised mono keycap (help modal)',
    category: 'Key caps (default)',
    sites: '~60 rows, plus the footer',
    where: ['ShortcutsHelpModal:114 (rows) and :130 (Esc footer)'],
    mapping: '<Kbd>{formatShortcut(key, isMac)}</Kbd>, flat',
    kind: 'look',
    what: 'The white raised mono keycaps with a shadow are flat muted chips in the app font. The biggest visible change of the migration.',
    why: 'Batch 2 (kbd-04). Ruled on the Finalise page (kbd2 = A): the help modal takes the same chip as every other key.',
    decision: KBD2,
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
    where: ['XyneCalendarMeetWith:257'],
    mapping: "<Kbd className='shrink-0 bg-background'>",
    kind: 'look',
    what: 'The tiny mono cap on the highlighted row is a 20px Kbd in the app font. It keeps the white page-background fill through one class, as before.',
    why: 'In Classic and Midnight --accent equals --muted, so the default fill would vanish on that row. Ruled on the Finalise page (kbd1 = A): keep today’s fill.',
    decision: KBD1,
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
        Priya <Kbd className='shrink-0 bg-background'>↵</Kbd>
      </span>
    ),
  },
  {
    id: 'raw-left',
    name: 'Raw <kbd> in code nobody can reach',
    category: 'Left for later',
    sites: 3,
    where: [
      'ChatInput/RelatedContextDialog:538-544 (disabled with enabled: false)',
      'UserGuide/FeatureDemo:709',
      'UserGuide/mocks/FeatureMock:1552',
    ],
    mapping: 'unchanged',
    kind: 'none',
    what: 'Nothing changed: these raw <kbd> elements are never rendered, so they were left as they are.',
    why: 'Not live code, so not migrated (kbd-04 note). Delete the dead code in its own change.',
    later: true,
    before: <kbd className='font-sans'>esc</kbd>,
    now: <kbd className='font-sans'>esc</kbd>,
  },
];

export const KBD_STORY: ComponentStory = {
  id: 'kbd',
  status: 'migrated',
  summary:
    'Every live key cap draws the @xyne/ui Kbd: ghost for shortcut annotations, default for keys that are the content.',
  artifact: 'https://claude.ai/artifact/VtTfNt2zsztaRbWXEMupwg',
  groups: GROUPS,
  behaviour: [
    {
      id: 'platform',
      title: 'Shortcut text follows the platform',
      before: 'The ticket save cap hard-coded the command symbol.',
      now: 'The text comes from formatShortcut, so Mac shows the command symbol and Windows shows Ctrl. The start-recording hint does the same. Guide cards keep their typed "Cmd/Ctrl + K" (kbd4 = B).',
      why: 'Batches 3 and 4: one source for shortcut text where the text is a real key.',
      decision: KBD5,
    },
    {
      id: 'aria',
      title: 'Screen readers hear the shortcut on three buttons',
      before: 'The hint was aria-hidden, so no shortcut was announced anywhere.',
      now: 'The call, voice input and discussion title buttons carry aria-keyshortcuts from the shortcut catalog (ariaKeyShortcuts). The visible hint stays aria-hidden.',
      why: 'D8 (16 Dec): menu rows and tooltips already name their control, so only these three triggers got it.',
      decision: D('D8', 'Ruled 16 Dec: aria-keyshortcuts on the three trigger buttons only.'),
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
      why: 'Stock package behaviour. No dashboard site draws a default Kbd in a tooltip today (tooltips use ghost), so nothing on screen depends on it.',
    },
  ],
  tokens: KBD_TOKENS,
  migration: {
    from: 'Hand-drawn key caps: local Key, StartKey and KeyCap components, raw <kbd> with copied classes, drawn spans, and the dim ShortcutHint text',
    wrapper:
      '@/components/ui/ShortcutHint (logic only: catalog lookup, platform text, aria-hidden, ariaKeyShortcuts)',
    to: '@xyne/ui/components/kbd',
    removed: [
      'local Key, StartKey and KeyCap components',
      '.canvas-link-menu-key rule in global.css',
      'hand-set key chip classes at about 40 sites',
    ],
    note: 'ShortcutHint keeps its props and now renders Kbd ghost; every other key is a Kbd, default where the key is the content.',
  },
};
