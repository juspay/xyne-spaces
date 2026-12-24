import { ReactElement, ReactNode, useState } from 'react';
import { Kbd, KbdGroup } from '@xyne/ui/components/kbd';
import { ArrowUpIcon, CornerDownLeftIcon } from 'lucide-react';
import { ShortcutHint } from '@/components/ui/ShortcutHint';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl } from '../controls';
import { px, useMeasured } from '../foundations/live';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Kbd playground. @xyne/ui Kbd (variant default | ghost, landed 15 Dec) and KbdGroup in every
 * context they restyle in, and, with "Dashboard usage" on, today's 19 key looks from the plan with
 * the variant each moves to (https://claude.ai/artifact/VtTfNt2zsztaRbWXEMupwg).
 */

const LAYOUTS = ['one Kbd per combo', 'KbdGroup, one Kbd per key'] as const;
type Layout = (typeof LAYOUTS)[number];
const CONTEXTS = ['plain', 'in a tooltip', 'on a highlighted row', 'on a primary button'] as const;
type Context = (typeof CONTEXTS)[number];
const ICONS = ['none', 'arrow-up', 'enter'] as const;
const VARIANTS = ['default', 'ghost'] as const;
type Variant = (typeof VARIANTS)[number];
type IconName = (typeof ICONS)[number];

interface Settings {
  variant: Variant;
  keys: string;
  layout: Layout;
  context: Context;
  icon: IconName;
  className: string;
}

const DEFAULTS: Settings = {
  variant: 'default',
  keys: '⌘ K',
  layout: 'one Kbd per combo',
  context: 'plain',
  icon: 'none',
  className: '',
};

const Icon = ({ name }: { name: IconName }): ReactElement | null =>
  name === 'arrow-up' ? <ArrowUpIcon /> : name === 'enter' ? <CornerDownLeftIcon /> : null;

const StockKeys = ({ s }: { s: Settings }): ReactElement => {
  const cls = s.className || undefined;
  const v = s.variant;
  if (s.layout === 'one Kbd per combo')
    return (
      <Kbd variant={v} className={cls}>
        <Icon name={s.icon} />
        {s.keys.replace(/\s+/g, '')}
      </Kbd>
    );
  return (
    <KbdGroup>
      {s.icon !== 'none' && (
        <Kbd variant={v} className={cls}>
          <Icon name={s.icon} />
        </Kbd>
      )}
      {s.keys
        .split(/\s+/)
        .filter(Boolean)
        .map((k, i) => (
          <Kbd key={`${k}-${i}`} variant={v} className={cls}>
            {k}
          </Kbd>
        ))}
    </KbdGroup>
  );
};

/** Draws the keys inside the chosen context, the way the dashboard would place them. */
const InContext = ({
  context,
  children,
}: {
  context: Context;
  children: ReactNode;
}): ReactElement => {
  if (context === 'in a tooltip')
    return (
      <div
        data-slot='tooltip-content'
        className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
      >
        Search {children}
      </div>
    );
  if (context === 'on a highlighted row')
    return (
      <div className='flex w-64 items-center justify-between rounded-md bg-accent px-2 py-1.5 text-sm text-accent-foreground'>
        Open settings {children}
      </div>
    );
  if (context === 'on a primary button')
    return (
      <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
        Stop recording {children}
      </span>
    );
  return <>{children}</>;
};

const toCode = (s: Settings): string => {
  const cls = `${s.variant === 'ghost' ? " variant='ghost'" : ''}${s.className ? ` className='${s.className}'` : ''}`;
  const icon =
    s.icon === 'arrow-up' ? '<ArrowUpIcon />' : s.icon === 'enter' ? '<CornerDownLeftIcon />' : '';
  const body =
    s.layout === 'one Kbd per combo'
      ? `<Kbd${cls}>${icon}${s.keys.replace(/\s+/g, '')}</Kbd>`
      : `<KbdGroup>\n${[
          icon && `  <Kbd${cls}>${icon}</Kbd>`,
          ...s.keys
            .split(/\s+/)
            .filter(Boolean)
            .map(k => `  <Kbd${cls}>${k}</Kbd>`),
        ]
          .filter(Boolean)
          .join('\n')}\n</KbdGroup>`;
  return `import { Kbd, KbdGroup } from '@xyne/ui/components/kbd';\n\n${body}`;
};

const Measured = ({ children }: { children: ReactNode }): ReactElement => {
  const [ref, box] = useMeasured(
    el => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    },
    root =>
      root.querySelector<HTMLElement>('[data-slot=kbd]') ??
      root.querySelector<HTMLElement>('kbd, [data-look]'),
  );
  return (
    <div className='flex flex-col items-center gap-2'>
      <div ref={ref} className='flex'>
        {children}
      </div>
      <span className='font-mono text-[11px] text-muted-foreground'>
        {box ? `${px(box.w)} × ${px(box.h)}` : '–'}
      </span>
    </div>
  );
};

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Kbd reads (packages/xyne-ui/src/components/kbd/index.tsx). */
export const KBD_TOKENS: readonly TokenUse[] = [
  { token: 'muted', uses: ['default: fill'] },
  { token: 'muted-foreground', uses: ['default: text'] },
  { token: 'border', uses: ['default: border (transparent inside a tooltip)'] },
  {
    token: 'background',
    uses: ['default inside a tooltip: fill at 20% and text'],
    dormant: 'tooltip fill at 10% in .dark hosts only',
  },
  // ghost reads no token: it inherits the surrounding text colour at 60% opacity.
];

// ---- Dashboard usage: the plan's 19 looks -------------------------------------------------------

const k = (cls: string, label: ReactNode = '⌘K'): ReactElement => (
  <span data-look className={cls}>
    {label}
  </span>
);

/** Today's old look, kept small beside the shipped code once a batch has migrated it. */
const Before = ({ children }: { children: ReactNode }): ReactElement => (
  <span className='flex items-center gap-2 opacity-60'>
    <span className='text-[10px] text-muted-foreground uppercase'>before</span>
    {children}
  </span>
);

const LOOKS: Look[] = [
  {
    id: 'dim',
    name: 'Dim text (ShortcutHint)',
    migrated: 'batch 4',
    where: '32 sites, 43 uses: components/ui/ShortcutHint.tsx, also inside ShortcutTooltip',
    today: (
      <>
        <span className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'>
          Search <ShortcutHint keys='mod+k' />
        </span>
        <span className='flex items-center gap-3 rounded-md bg-accent px-2 py-1.5 text-sm text-accent-foreground'>
          Inbox <ShortcutHint keys='mod+k' />
        </span>
        <span className='flex items-center gap-3 px-2 py-1.5 text-sm text-foreground'>
          Inbox <ShortcutHint keys='mod+k' />
        </span>
      </>
    ),
    variant: 'ghost',
    planned: (
      <>
        <span
          data-slot='tooltip-content'
          className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
        >
          Search <Kbd variant='ghost'>⌘K</Kbd>
        </span>
        <span className='flex items-center gap-3 rounded-md bg-accent px-2 py-1.5 text-sm text-accent-foreground'>
          Inbox <Kbd variant='ghost'>⌘K</Kbd>
        </span>
        <span className='flex items-center gap-3 px-2 py-1.5 text-sm text-foreground'>
          Inbox <Kbd variant='ghost'>⌘K</Kbd>
        </span>
      </>
    ),
    mapping: "<Kbd variant='ghost' aria-hidden>{formatShortcut(…)}</Kbd>",
    note: 'Ghost inherits size, weight and colour at 60%, as ShortcutHint does today, so it reads in a tooltip, on a highlighted row and inline. Exception: the Preferences overlay sentence “Press ⌘⇧O to hide or show it.” (PreferencesModal, dim text today) moves to default, because the key is the content there.',
  },
  {
    id: 'muted-chip',
    name: 'Muted bordered chip',
    where:
      '12 uses: SdlcHubSwitcher:17 Key, InAppBrowser/TabSwitcher:33 Key, StartPage:117 StartKey, AddressBar:328',
    migrated: 'batch 1',
    today: (
      <span className='flex flex-col items-start gap-2'>
        <span className='flex items-center gap-1.5 text-xs text-muted-foreground'>
          <Kbd>⌘K</Kbd>Search tabs
        </span>
        <span className='flex items-center gap-1.5 text-xs text-muted-foreground'>
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
          </KbdGroup>
          <Kbd>↵</Kbd>
          <Kbd>esc</Kbd>
        </span>
        <Before>
          {k(
            'rounded border border-border bg-muted px-1.5 py-px font-sans text-[11px] text-muted-foreground',
          )}
        </Before>
      </span>
    ),
    variant: 'default',
    planned: <Kbd>⌘K</Kbd>,
    mapping:
      "shipped: Key components deleted; <Kbd>, ↑ ↓ in a <KbdGroup>; StartPage inlines <Kbd>{keys}</Kbd>{label}; AddressBar <Kbd className='hidden shrink-0 sm:inline-flex'>↵</Kbd>",
  },
  {
    id: 'slash',
    migrated: 'Kbd batches 1–4',
    name: 'Slash header chip',
    where: 'CommandSelector:123',
    today: k('rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[10px]', '/'),
    variant: 'default',
    planned: <Kbd>/</Kbd>,
    mapping: '<Kbd>',
  },
  {
    id: 'composer',
    migrated: 'Kbd batches 1–4',
    name: 'Composer footer chip',
    where: 'ComposerMenus:518',
    today: k('rounded border border-border/80 bg-muted px-1 font-sans text-[11px]', '↵'),
    variant: 'default',
    planned: <Kbd>↵</Kbd>,
    mapping: '<Kbd>',
  },
  {
    id: 'explorer',
    name: 'Explorer chip',
    where: '4 uses: SdlcFolderPage:842 ExplorerKey',
    migrated: 'batch 1',
    today: (
      <span className='flex flex-col items-start gap-2'>
        <span className='flex items-center gap-1.5'>
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
          </KbdGroup>
          <Kbd>E</Kbd>
        </span>
        <Before>
          {k(
            'inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-muted/50 px-1 font-sans text-[11px] text-muted-foreground',
            'E',
          )}
        </Before>
      </span>
    ),
    variant: 'default',
    planned: <Kbd>E</Kbd>,
    mapping: 'shipped: ExplorerKey returns <Kbd>{formatShortcut(…)}</Kbd>; ↑ ↓ in a <KbdGroup>',
  },
  {
    id: 'outline',
    migrated: 'Kbd batches 1–4',
    name: 'Outline chip',
    where: 'ChatInput:1614 (Tab)',
    today: k('rounded border border-border px-1 font-sans text-[11px] leading-4', 'Tab'),
    variant: 'default',
    planned: <Kbd>Tab</Kbd>,
    mapping: '<Kbd> (batch 2)',
  },
  {
    id: 'palette',
    name: 'Palette square',
    where: '5 uses: ChannelCommandMenu:6039 (spans)',
    migrated: 'batch 3',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {
          <KbdGroup>
            <Kbd>
              <ArrowUpIcon />
            </Kbd>
            <Kbd>⌥↵</Kbd>
          </KbdGroup>
        }
        <Before>
          {
            <>
              <span data-look className='rounded-lg bg-muted p-1'>
                <ArrowUpIcon size={10} />
              </span>
              <span className='flex items-center gap-1 rounded-lg bg-muted px-1.5 py-1 leading-none'>
                ⌥↵
              </span>
            </>
          }
        </Before>
      </span>
    ),
    variant: 'default',
    planned: (
      <KbdGroup>
        <Kbd>
          <ArrowUpIcon />
        </Kbd>
        <Kbd>⌥↵</Kbd>
      </KbdGroup>
    ),
    mapping: 'shipped: <KbdGroup><Kbd>…</Kbd></KbdGroup>',
  },
  {
    id: 'canvas',
    name: 'Canvas menu chip',
    where: 'CanvasLinkActions:32 via .canvas-link-menu-key (global.css:3062)',
    migrated: 'batch 4',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {
          <span className='flex items-center gap-3 rounded-md px-2 py-1.5 text-sm text-foreground'>
            Open in canvas <Kbd variant='ghost'>⌘↵</Kbd>
          </span>
        }
        <Before>
          {
            <span
              data-look
              className='rounded bg-muted px-[0.3rem] py-[0.05rem] text-[0.7rem] tracking-[0.02em] text-muted-foreground'
            >
              ⌘↵
            </span>
          }
        </Before>
      </span>
    ),
    variant: 'ghost',
    planned: (
      <span className='flex items-center gap-3 rounded-md px-2 py-1.5 text-sm text-foreground'>
        Open in canvas <Kbd variant='ghost'>⌘↵</Kbd>
      </span>
    ),
    mapping: "shipped: <Kbd variant='ghost'>; delete the .canvas-link-menu-key rule",
  },
  {
    id: 'dim-mono',
    name: 'Dim mono text',
    where: 'TicketHeader.tsx:621–632 (TicketHeaderMenu: Previous ticket K, Next ticket J)',
    migrated: 'batch 4',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {
          <span className='flex items-center gap-3 rounded-md px-2 py-1.5 text-sm text-foreground'>
            Previous ticket <Kbd variant='ghost'>K</Kbd>
          </span>
        }
        <Before>{k('font-mono text-[11px] font-medium text-muted-foreground/70', 'K')}</Before>
      </span>
    ),
    variant: 'ghost',
    planned: (
      <span className='flex items-center gap-3 rounded-md px-2 py-1.5 text-sm text-foreground'>
        Previous ticket <Kbd variant='ghost'>K</Kbd>
      </span>
    ),
    mapping: "shipped: <Kbd variant='ghost'>",
  },
  {
    id: 'save-cap',
    name: 'Raised save cap',
    where: 'TicketDetails:4819 (description editor, "⌘↵ to save")',
    migrated: 'batch 3',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {<Kbd>⌘↵</Kbd>}
        <Before>
          {k(
            'rounded-[5px] border border-border bg-background px-[5px] py-0.5 font-mono text-[11px] font-medium',
            '⌘↵',
          )}
        </Before>
      </span>
    ),
    variant: 'default',
    planned: <Kbd>⌘↵</Kbd>,
    mapping:
      "shipped: <Kbd>{formatShortcut('mod+enter', isMac)}</Kbd> ; drops the hard-coded ⌘ vs Ctrl",
  },
  {
    id: 'bare',
    migrated: 'Kbd batches 1–4',
    name: 'Bare <kbd>',
    where: '2: SchemaJsonEditor:112',
    today: <kbd data-look>Ctrl + Space</kbd>,
    variant: 'default',
    planned: <Kbd>Ctrl Space</Kbd>,
    mapping: '<Kbd> (batch 2)',
  },
  {
    id: 'guide-card',
    migrated: 'Kbd batches 1–4',
    name: 'Guide card mono chip',
    where: 'FeatureCard:54',
    today: k(
      'mt-1 shrink-0 rounded border border-border bg-muted/60 px-1.5 py-0.5 text-xs text-muted-foreground',
      'Cmd/Ctrl + K',
    ),
    variant: 'default',
    planned: <Kbd>⌘K</Kbd>,
    mapping: '<Kbd>{formatShortcut(…)}</Kbd>',
  },
  {
    id: 'raised',
    migrated: 'Kbd batches 1–4',
    name: 'Raised mono keycap (help modal)',
    where: 'ShortcutsHelpModal:111, about 60 rows',
    today: k(
      'inline-flex min-w-[28px] items-center justify-center rounded-md border border-border bg-background px-2 py-1 font-mono text-xs font-medium text-foreground shadow-xs',
      '⌘',
    ),
    variant: 'default',
    planned: <Kbd>⌘</Kbd>,
    mapping: 'flat <Kbd>; raised only via a dashboard className (decision 4)',
    undecided: true,
  },
  {
    id: 'raised-footer',
    migrated: 'Kbd batches 1–4',
    name: 'Raised keycap, help footer',
    where: 'ShortcutsHelpModal:132',
    today: k(
      'inline-flex items-center justify-center rounded border border-border bg-background px-2 py-0.5 font-mono font-medium text-muted-foreground shadow-xs',
      '?',
    ),
    variant: 'default',
    planned: <Kbd>?</Kbd>,
    mapping: '<Kbd>',
  },
  {
    id: 'prefs',
    name: 'Preferences keycap',
    where: '8: Preferences:186 KeyCap (lines 919, 927, 1947)',
    migrated: 'batch 1',
    today: (
      <span className='flex flex-col items-start gap-2'>
        <span className='text-sm text-foreground'>
          Start a new line (use <Kbd>Shift</Kbd> / <Kbd>⌘</Kbd> + <Kbd>Enter</Kbd>)
        </span>
        <Before>
          <span className='flex gap-1'>
            {['⌘', '⇧', 'K'].map(c => (
              <span
                key={c}
                data-look
                className='inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 align-middle text-[11px] leading-none font-medium text-foreground'
              >
                {c}
              </span>
            ))}
          </span>
        </Before>
      </span>
    ),
    variant: 'default',
    planned: (
      <span className='text-sm text-foreground'>
        Start a new line (use <Kbd>Shift</Kbd> / <Kbd>⌘</Kbd> + <Kbd>Enter</Kbd>)
      </span>
    ),
    mapping:
      'shipped: KeyCap deleted; one <Kbd> per key in the sentence; search footer ↑ ↓ in a <KbdGroup>',
    note: 'Joined by the Preferences overlay sentence “Press ⌘⇧O to hide or show it.”, dim text today, which moves to default.',
  },
  {
    id: 'guide-chip',
    migrated: 'Kbd batches 1–4',
    name: 'Guide chip keycap',
    where: 'UserGuideScreen:121',
    today: k(
      'inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[12px] font-semibold text-foreground shadow-xs',
      'Cmd/Ctrl + K',
    ),
    variant: 'default',
    planned: <Kbd>⌘K</Kbd>,
    mapping: 'stays a Button with a <Kbd> inside',
  },
  {
    id: 'meet',
    migrated: 'Kbd batches 1–4',
    name: 'Tiny mono cap on the active row',
    where: 'XyneCalendarMeetWith:252',
    today: (
      <span className='flex items-center gap-3 rounded-md bg-accent px-2 py-1.5 text-sm'>
        Priya
        {k(
          'shrink-0 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground',
          '↵',
        )}
      </span>
    ),
    variant: 'default',
    planned: (
      <span className='flex items-center gap-3 rounded-md bg-accent px-2 py-1.5 text-sm'>
        Priya <Kbd>↵</Kbd>
      </span>
    ),
    mapping: '<Kbd>; loses its box on bg-accent (open active-colour flag)',
    note: '--accent equals --muted in both themes, so the muted chip fades on this active row. Shown as it lands; the row token is the user’s call.',
    undecided: true,
  },
  {
    id: 'desk-tooltip',
    name: 'Desk tooltip cap',
    where: '2: SupportScreen:6175, :6202',
    migrated: 'batch 4',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {
          <span
            data-slot='tooltip-content'
            className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
          >
            Reply <Kbd variant='ghost'>R</Kbd>
          </span>
        }
        <Before>
          {
            <span className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'>
              Reply
              {k(
                'rounded border border-background/20 bg-background/15 px-1 py-px font-mono text-[10px] uppercase',
                'r',
              )}
            </span>
          }
        </Before>
      </span>
    ),
    variant: 'ghost',
    planned: (
      <span
        data-slot='tooltip-content'
        className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
      >
        Reply <Kbd variant='ghost'>R</Kbd>
      </span>
    ),
    mapping: "shipped: <Kbd variant='ghost'>; takes the tooltip’s text colour at 60%",
  },
  {
    id: 'recording',
    name: 'Caps on the primary button',
    where: '3: RecordingControlsOverlay:65',
    migrated: 'batch 4',
    today: (
      <span className='flex flex-col items-start gap-2'>
        {
          <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
            Stop <Kbd variant='ghost'>⌘⌥X</Kbd>
          </span>
        }
        <Before>
          {
            <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
              Stop
              <span className='flex gap-1'>
                {['⌘', '⌥', 'X'].map(c => (
                  <span
                    key={c}
                    data-look
                    className='flex size-5 items-center justify-center rounded-md border border-primary-foreground/20 bg-primary-foreground/10 font-mono text-[10px] font-semibold text-primary-foreground/80'
                  >
                    {c}
                  </span>
                ))}
              </span>
            </span>
          }
        </Before>
      </span>
    ),
    variant: 'ghost',
    planned: (
      <span className='inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground'>
        Stop <Kbd variant='ghost'>⌘⌥X</Kbd>
      </span>
    ),
    mapping: "shipped: <Kbd variant='ghost'>, no className: takes primary-foreground at 60%",
  },
];

const onRow = (children: ReactNode): ReactElement => (
  <span className='flex w-52 items-center justify-between rounded-md bg-accent px-2 py-1.5 text-sm text-accent-foreground'>
    Open settings {children}
  </span>
);

export const DECISIONS: Decision[] = [
  {
    title: 'Kbd on a highlighted row (--accent equals --muted)',
    activeColor: true,
    detail:
      'In Classic and Midnight --accent and --muted are the same value, so a stock Kbd on a focus:bg-accent / aria-selected:bg-accent row loses its box. The text stays readable.',
    options: [
      {
        label: '(a) Keep bg-muted',
        preview: onRow(<Kbd>⌘,</Kbd>),
        note: 'The chip fades into the highlight.',
      },
      {
        label: '(b) bg-background on highlighted rows',
        preview: onRow(<Kbd className='bg-background'>⌘,</Kbd>),
        note: 'e.g. in-data-[highlighted]:bg-background at the call site',
      },
      {
        label: '(c) Text until a @xyne/ui DropdownMenu brings its shortcut slot',
        preview: onRow(<ShortcutHint keys='mod+,' />),
      },
    ],
  },
  {
    title: '2. One Kbd per combo, or one per key',
    detail: 'Recommended: per combo, except Preferences, Recording and the palette ↑ ↓.',
    options: [
      { label: 'Per combo', preview: <Kbd>⌘⇧K</Kbd> },
      {
        label: 'Per key (KbdGroup)',
        preview: (
          <KbdGroup>
            <Kbd>⌘</Kbd>
            <Kbd>⇧</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
        ),
      },
    ],
  },
  {
    title: '3. Inter or Geist Mono',
    detail: 'Recommended: Inter; Geist Mono draws ⌘ with a fallback glyph.',
    options: [
      { label: 'Inter (stock font-sans)', preview: <Kbd>⌘⇧K</Kbd> },
      { label: 'Geist Mono', preview: <Kbd className='font-mono'>⌘⇧K</Kbd> },
    ],
  },
  {
    title: '4. Flat or raised keycap',
    detail: 'Recommended: flat; raised only through a dashboard className.',
    options: [
      { label: 'Flat (stock)', preview: <Kbd>⌘</Kbd> },
      {
        label: 'Raised (help modal look)',
        preview: (
          <Kbd className='border border-border bg-background text-foreground shadow-xs'>⌘</Kbd>
        ),
      },
    ],
  },
  {
    title: '5. The tooltip chip in Midnight',
    detail: 'A grey background/20 chip on the light tooltip. Recommended: accept.',
    options: [
      {
        label: 'Stock in a tooltip',
        preview: (
          <span
            data-slot='tooltip-content'
            className='inline-flex items-center gap-2 rounded-md bg-foreground px-3 py-1.5 text-xs text-background'
          >
            Search <Kbd>⌘K</Kbd>
          </span>
        ),
        note: 'Switch theme to Midnight to see it.',
      },
    ],
  },
];

export const KbdPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));

  const tokens = <TokensTable component='Kbd' tokens={KBD_TOKENS} />;
  const notes = (
    <Note>
      Kbd has two variants (package edit landed 15 Dec; <code>kbdVariants</code> is exported and the
      kbd carries <code>data-variant</code>). <code>default</code> is the shadcn chip plus a border:
      a flat 20px chip (<code>h-5 min-w-5</code>), 4px corners, Inter 12px medium,{' '}
      <code>muted</code> fill, <code>muted-foreground</code> text and a <code>border</code> border;
      inside <code>data-slot=&quot;tooltip-content&quot;</code> it switches to{' '}
      <code>background</code> at 20% with a transparent border. <code>ghost</code> has no box: it
      inherits font, size, weight and colour, adds <code>tabular-nums</code> and sits at 60%
      opacity, as ShortcutHint does today. Picked by role: ghost annotates a labelled command (menu
      rows, tooltips, buttons); default is for keys that are the content (footers, the help list,
      Preferences, “Press Esc”, composer hints). Decision 1 (chip or dim text) is settled by this.
      Still open: Inter or Geist Mono, and the active-row token. <code>KbdGroup</code> renders a{' '}
      <code>kbd</code> with a 4px gap. Plan:{' '}
      <code>https://claude.ai/artifact/VtTfNt2zsztaRbWXEMupwg</code>.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <Measured key={JSON.stringify(s)}>
          <InContext context={s.context}>
            <StockKeys s={s} />
          </InContext>
        </Measured>
      }
      code={toCode(s)}
      dashboardLabel='Dashboard today · ShortcutHint (the most used look)'
      dashboardPreview={
        <InContext context={s.context}>
          <ShortcutHint keys='mod+k' />
        </InContext>
      }
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Props'>
            <SelectControl
              label='variant'
              value={s.variant}
              options={VARIANTS}
              onChange={v => set('variant', v)}
              hint='ghost: a shortcut beside a labelled command; default: keys that are the content'
            />
            <TextControl
              label='children (keys)'
              value={s.keys}
              onChange={v => set('keys', v)}
              hint='Space-separated; per-key layout puts each in its own Kbd'
            />
            <SelectControl
              label='layout'
              value={s.layout}
              options={LAYOUTS}
              onChange={v => set('layout', v)}
            />
            <SelectControl
              label='icon'
              value={s.icon}
              options={ICONS}
              onChange={v => set('icon', v)}
              hint='svg children default to 12px'
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='bg-background'
            />
          </ControlGroup>
          <ControlGroup title='Context'>
            <SelectControl
              label='placed'
              value={s.context}
              options={CONTEXTS}
              onChange={v => set('context', v)}
              hint='In a tooltip it reads background at 20%'
            />
          </ControlGroup>
        </>
      }
      sections={[
        {
          id: 'contexts',
          label: 'Contexts',
          content: (
            <div className='grid grid-cols-1 gap-3 sm:grid-cols-2' data-inspect-root>
              {CONTEXTS.map(c => (
                <div
                  key={c}
                  className={cn(
                    'flex flex-col items-center gap-3 rounded-lg border border-border p-5',
                  )}
                >
                  {VARIANTS.map(v => (
                    <div key={v} className='flex items-center gap-3'>
                      <span className='w-12 font-mono text-[11px] text-muted-foreground'>{v}</span>
                      <InContext context={c}>
                        <StockKeys s={{ ...s, variant: v, context: c }} />
                      </InContext>
                    </div>
                  ))}
                  <span className='font-mono text-[11px] text-muted-foreground'>{c}</span>
                </div>
              ))}
            </div>
          ),
        },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
      compareSections={[
        {
          id: 'looks',
          label: 'Dashboard usage',
          content: (
            <Block
              title='Today’s looks, from the plan'
              description='56 live sites, 90 rendered uses, 19 looks. Today’s column uses each site’s exact classes (ShortcutHint is the real component); rows marked migrated show the code that now ships, with the old look below it. The next columns show the variant each look moves to and the Kbd drawn with it.'
            >
              <LooksTable looks={LOOKS} plannedLabel='On @xyne/ui, with that variant' />
            </Block>
          ),
        },
        { id: 'decisions', label: 'Open decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};
