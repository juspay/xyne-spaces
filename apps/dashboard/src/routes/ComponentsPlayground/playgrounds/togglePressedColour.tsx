import { ReactElement, ReactNode } from 'react';
import { Bold, Globe, MessageSquarePlus, Mic, Pin, Target } from 'lucide-react';
import { Button } from '@xyne/ui/components/button';
import { Toggle } from '@xyne/ui/components/toggle';
import { cn } from '@/utils/classNames';

/**
 * The 46 sites whose pressed look was a colour (coral, blue, red, indigo, a coloured icon) before the
 * migration and is now the neutral `bg-muted` fill, in the 8 groups of the Toggle plan's pressed-colour
 * review (https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN#review). The user kept the applied
 * migration on 23 Dec.
 *
 * Current to HEAD a1fb4079d3: every `file:line` is the `<Toggle` tag (or, for Insert image, the
 * `<Button` tag) read with `git show HEAD:<file>`. Each site carries the package variant and size it
 * takes at HEAD, so the story and the old playground tab draw the same thing. "Before" classes are the
 * exact classes `main` builds, redrawn here, not imported.
 */

export type ToggleVariant = 'default' | 'outline';
export type ToggleSize = 'xs' | 'sm' | 'default' | 'lg' | 'icon-xs' | 'icon-sm' | 'icon';

export type Site = {
  label: string;
  file: string;
  screen: string;
  /** What the pressed look was on main. */
  before: string;
  /** Main's classes for the idle sample, and what main added when pressed. */
  base: string;
  on: string;
  icon: ReactNode;
  text?: string;
  /** What the site passes to the Toggle at HEAD. */
  variant: ToggleVariant;
  size: ToggleSize;
  /** Extra classes the site passes at HEAD (the Toggle's own look is not repeated here). */
  className?: string;
  /** A ghost Button with `aria-expanded` at HEAD, not a Toggle (the compact toolbar's Insert image). */
  asButton?: boolean;
};

export type Group = { id: string; title: string; note: string; sites: Site[] };

const BTN = 'inline-flex shrink-0 items-center justify-center cursor-default';
const ICO = 'size-4';
const ICO_SM = 'size-3.5';

// ---- G1: the four toolbars ------------------------------------------------------------------------

type ToolbarKind = 'composer' | 'compact' | 'mobile' | 'email';

/** Main's `buttonClass(active)` for each toolbar, and the size each takes at HEAD. */
const TOOLBAR_BASE: Record<ToolbarKind, string> = {
  composer: `${BTN} rounded p-1.5 text-muted-foreground transition duration-200 ease-in-out hover:bg-accent`,
  compact: `${BTN} rounded pt-[6px] pr-[8px] pb-[7px] pl-[8px] text-muted-foreground transition duration-200 ease-in-out hover:bg-accent`,
  mobile: `${BTN} shrink-0 rounded p-1.5 text-muted-foreground transition duration-200 ease-in-out hover:bg-accent`,
  email: `${BTN} rounded p-1 text-muted-foreground transition duration-200 ease-in-out hover:bg-accent`,
};
const TOOLBAR_SIZE: Record<ToolbarKind, ToggleSize> = {
  composer: 'icon-sm',
  compact: 'icon-sm',
  mobile: 'icon-sm',
  email: 'icon-xs',
};
const TOOLBAR_SIZE_NOTE: Record<ToolbarKind, string> = {
  composer: '28×28, r4',
  compact: 'about 32×29, r4',
  mobile: '28×28, r4',
  email: '22×22, r4',
};

const toolbar = (
  kind: ToolbarKind,
  label: string,
  file: string,
  screen: string,
  extra?: Partial<Site>,
): Site => ({
  label,
  file,
  screen,
  before: `grey fill, coral icon (${TOOLBAR_SIZE_NOTE[kind]})`,
  base: TOOLBAR_BASE[kind],
  on: 'bg-muted text-primary',
  icon: <Bold className={kind === 'email' ? ICO_SM : ICO} />,
  variant: 'default',
  size: TOOLBAR_SIZE[kind],
  ...extra,
});

const EDITOR = 'components/ui/EditorToolbar/EditorToolbar.tsx';
const MOBILE = 'components/ui/EditorToolbar/MobileEditorToolbar.tsx';
const EMAIL = 'components/xyne-desk/EmailEditor/EmailEditorToolbar.tsx';

const composer = (name: string, line: number): Site =>
  toolbar('composer', `Composer · ${name}`, `${EDITOR}:${line}`, 'Chat composer formatting');
const mobile = (name: string, line: number): Site =>
  toolbar('mobile', `Mobile · ${name}`, `${MOBILE}:${line}`, 'Chat composer formatting (mobile)');
const email = (name: string, line: number): Site =>
  toolbar('email', `Email · ${name}`, `${EMAIL}:${line}`, 'Desk email editor');

const G1_SITES: Site[] = [
  ...(
    [
      ['Bold', 222],
      ['Italic', 236],
      ['Underline', 249],
      ['Strikethrough', 262],
      ['Highlight', 276],
      ['Inline code', 308],
      ['Code block', 322],
      ['Insert link', 342],
      ['Quote', 464],
      ['Bullet list', 478],
      ['Numbered list', 491],
    ] as const
  ).map(([n, l]) => composer(n, l)),
  toolbar(
    'compact',
    'Compact · Task list',
    `${EDITOR}:512`,
    'Compact toolbar (compact variant only)',
  ),
  toolbar('compact', 'Compact · Quote', `${EDITOR}:527`, 'Compact toolbar (compact variant only)'),
  toolbar(
    'compact',
    'Compact · Insert image',
    `${EDITOR}:366`,
    'Compact toolbar (a ghost Button with aria-expanded, not a Toggle)',
    {
      before:
        'a toggle-looking button: grey fill with a coral icon while the picker is open (about 32×29, r4)',
      asButton: true,
    },
  ),
  ...(
    [
      ['Bold', 183],
      ['Italic', 196],
      ['Strikethrough', 209],
      ['Highlight', 222],
      ['Inline code', 251],
      ['Code block', 267],
      ['Insert link', 280],
      ['Quote', 296],
      ['Bullet list', 309],
      ['Numbered list', 322],
    ] as const
  ).map(([n, l]) => mobile(n, l)),
  ...(
    [
      ['Bold', 432],
      ['Italic', 444],
      ['Underline', 456],
      ['Strikethrough', 468],
      ['Align left', 572],
      ['Align center', 584],
      ['Align right', 596],
      ['Bullet list', 611],
      ['Numbered list', 624],
      ['Quote', 637],
      ['Insert link', 656],
    ] as const
  ).map(([n, l]) => email(n, l)),
];

// ---- G2 to G8 -------------------------------------------------------------------------------------

const COMPARE: Site = {
  label: 'Compare how results ranked',
  file: 'components/Chat/SearchResults/SearchResults.tsx:1546',
  screen: 'Search results',
  before:
    'solid coral (bg-primary), white ink, shadow-xs; bordered at rest; no aria-pressed (93×26, r6)',
  base: `${BTN} gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition`,
  on: 'border-0 bg-primary text-primary-foreground shadow-xs',
  icon: null,
  text: 'Compare',
  variant: 'outline',
  size: 'sm',
};

const diff = (file: string, screen: string): Site => ({
  label: 'Diff',
  file,
  screen,
  before:
    'a Button: rest secondary grey fill (now none); pressed solid coral (variant default), white ink (68×32, r6)',
  base: `${BTN} h-8 gap-1.5 rounded-md bg-secondary px-3 text-sm font-medium text-secondary-foreground`,
  on: 'bg-primary text-primary-foreground',
  icon: null,
  text: 'Diff',
  variant: 'default',
  size: 'default',
});

const ANNOTATE: Site = {
  label: 'Annotate / Stop picking',
  file: 'components/workspaceItems/annotate/AnnotateBox.tsx:87',
  screen: 'Ask AI chat, workspace item',
  before: 'solid coral, white ink (28×28, r6)',
  base: `${BTN} size-7 place-items-center self-center rounded-md text-muted-foreground`,
  on: 'bg-primary text-primary-foreground',
  icon: <MessageSquarePlus className={ICO} />,
  variant: 'default',
  size: 'icon-sm',
  className: 'shrink-0 self-center',
};

const streams = (label: string, line: number, icon: ReactNode): Site => ({
  label,
  file: `components/Streams/components/StreamColumn/StreamColumn.tsx:${line}`,
  screen: 'Streams column header',
  before: 'transparent fill, coral icon, coral 10% tint on hover (26×26, r6)',
  base: `${BTN} shrink-0 rounded-md p-1.5 text-muted-foreground`,
  on: 'text-primary opacity-100',
  icon,
  variant: 'default',
  size: 'icon-sm',
});

export const GROUPS: Group[] = [
  {
    id: 'g1',
    title: 'G1 · Coral icon on a grey fill → ink on the neutral fill',
    note: '35 sites in four toolbars: composer 11, compact toolbar 3, mobile 10, email 11. The grey fill was already there; only the icon colour goes. 34 are Toggles; Insert image is a ghost Button with aria-expanded. Lines are the `<Toggle` tag; the Toggle plan cites the `pressed` prop line, one or two lower.',
    sites: G1_SITES,
  },
  {
    id: 'g2',
    title: 'G2 · Solid coral fill → neutral fill',
    note: '4 sites. Pressed was solid coral with white ink. Canvas Diff also changes at rest, from a grey fill to none.',
    sites: [
      COMPARE,
      diff('components/Canvas/CanvasScreen/CanvasScreen.tsx:1734', 'Canvas screen'),
      diff('components/Canvas/CanvasTab/CanvasTab.tsx:1336', 'Canvas tab'),
      ANNOTATE,
    ],
  },
  {
    id: 'g3',
    title: 'G3 · Coral icon with no fill → neutral fill',
    note: '2 sites (Streams). Pressed was only a coral icon on a transparent fill.',
    sites: [
      streams('Enter / Exit focus mode', 525, <Target className={ICO_SM} />),
      streams('Pin / Unpin column', 899, <Pin className={ICO_SM} />),
    ],
  },
  {
    id: 'g4',
    title: 'G4 · Coral tint plus border → neutral fill',
    note: '1 site.',
    sites: [
      {
        label: 'Publish / Unpublish to channel',
        file: 'components/BarCustomize/AppPickerDialog.tsx:243',
        screen: 'Add apps dialog (channel tabs menu)',
        before: 'coral tint with a coral border (28×28, r6)',
        base: `${BTN} mr-3 size-7 rounded-md border border-border text-muted-foreground`,
        on: 'border-primary/30 bg-primary/10 text-primary',
        icon: <Globe className={ICO_SM} />,
        variant: 'outline',
        size: 'icon-sm',
        className: 'mr-3 shrink-0',
      },
    ],
  },
  {
    id: 'g5',
    title: 'G5 · Blue tint plus border → neutral fill',
    note: '1 site. Measured blue, not coral.',
    sites: [
      {
        label: 'Chat (panel opener)',
        file: 'components/DynamicDashboard/DynamicDashboardScreen.tsx:288',
        screen: 'Dynamic dashboard header',
        before:
          'white with a grey border; on: 10% blue tint, blue border, dark ink that does not flip in Midnight (75×32, r8)',
        base: `${BTN} h-8 gap-1.5 rounded-lg border border-xyne-gray-200 bg-white px-3 text-[13px] leading-[18px] font-medium text-xyne-gray-900`,
        on: 'border-xyne-primary-500 bg-xyne-primary-500/10',
        icon: null,
        text: 'Chat',
        variant: 'outline',
        size: 'default',
      },
    ],
  },
  {
    id: 'g6',
    title: 'G6 · Action-colour outline → neutral fill',
    note: '1 site. The action colour is green in Classic and blue in Midnight.',
    sites: [
      {
        label: 'Mic on / Mic off',
        file: 'components/ErrorReportModal/ErrorReportModal.tsx:476',
        screen: 'Report issue → Record screen (desktop app only)',
        before: 'action-colour border and ink, no fill; no aria-pressed (78×26, r6)',
        base: `${BTN} gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground`,
        on: 'border-action-primary text-action-primary',
        icon: <Mic className={ICO_SM} />,
        text: 'Mic off',
        variant: 'outline',
        size: 'sm',
      },
    ],
  },
  {
    id: 'g7',
    title: 'G7 · Indigo tint → neutral fill',
    note: '1 site. Measured indigo: fill rgb(238,240,251), ink rgb(68,91,178) in Classic.',
    sites: [
      {
        label: 'Turn on / off exact search ("ab")',
        file: 'components/Tickets/TicketsHeader/TicketSearchInput.tsx:70',
        screen: 'Tickets search box (release detail)',
        before: 'on: pale indigo fill, indigo ink (33×18, r4)',
        base: `${BTN} rounded px-1 text-[11px] leading-[18px] font-semibold text-muted-foreground/60`,
        on: 'bg-[rgb(238,240,251)] text-[rgb(68,91,178)]',
        icon: null,
        text: '"ab"',
        variant: 'default',
        size: 'xs',
        className: 'shrink-0',
      },
    ],
  },
  {
    id: 'g8',
    title: 'G8 · Red tint → neutral fill',
    note: '1 site, in the dev-only voice debugger.',
    sites: [
      {
        label: 'problems only',
        file: 'components/Voice/DiagnosePanel.tsx:211',
        screen: 'Voice mode → Voice debugger (dev builds)',
        before: 'on: destructive 10% red tint, red text; no aria-pressed (92×20, r4)',
        base: `${BTN} rounded px-1.5 py-0.5 text-xs text-muted-foreground`,
        on: 'bg-destructive/10 text-destructive',
        icon: null,
        text: 'problems only',
        variant: 'default',
        size: 'xs',
      },
    ],
  },
];

const Row = ({ site }: { site: Site }): ReactElement => (
  <tr className='border-b border-border align-top last:border-0'>
    <td className='p-2'>
      <div className='font-medium text-foreground'>{site.label}</div>
      <code className='break-all text-[10px] text-muted-foreground'>{site.file}</code>
      <div className='text-[11px] text-muted-foreground'>{site.screen}</div>
    </td>
    <td className='p-2 text-[11px] text-muted-foreground'>{site.before}</td>
    <td className='p-2'>
      <div className='flex items-center gap-2'>
        <span className={cn(site.base)}>
          {site.icon}
          {site.text}
        </span>
        <span className={cn(site.base, site.on)}>
          {site.icon}
          {site.text}
        </span>
      </div>
    </td>
    <td className='p-2'>
      <div className='flex items-center gap-2'>
        {site.asButton ? (
          <>
            <Button variant='ghost' size='icon-sm' aria-label='closed'>
              {site.icon}
            </Button>
            <Button variant='ghost' size='icon-sm' aria-expanded aria-label='open'>
              {site.icon}
            </Button>
          </>
        ) : (
          <>
            <Toggle
              variant={site.variant}
              size={site.size}
              className={site.className}
              aria-label='idle'
            >
              {site.icon}
              {site.text}
            </Toggle>
            <Toggle
              variant={site.variant}
              size={site.size}
              className={site.className}
              pressed
              aria-label='pressed'
            >
              {site.icon}
              {site.text}
            </Toggle>
          </>
        )}
      </div>
    </td>
  </tr>
);

export const PressedColourTab = (): ReactElement => (
  <div className='flex flex-col gap-6'>
    <p className='text-xs text-muted-foreground'>
      46 sites whose pressed look was a colour and is now the neutral <code>bg-muted</code> fill, in
      the Toggle plan&apos;s 8 groups by look (G1 to G8), colours as measured there. Each row draws
      the exact classes main builds (idle, pressed) next to the package Toggle (idle, pressed) with
      the variant and size the site passes at HEAD. Ruled 21 Dec; the user kept all 8 groups as
      migrated on 23 Dec. Old looks are redrawn from the code on main, not captured from the app.
    </p>
    {GROUPS.map(g => (
      <section key={g.id} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium text-foreground'>
          {g.title} <span className='text-muted-foreground'>· {g.sites.length}</span>
        </h3>
        <p className='text-xs text-muted-foreground'>{g.note}</p>
        <table className='w-full border-collapse text-left text-xs'>
          <thead>
            <tr className='border-b border-border text-[10px] uppercase text-muted-foreground'>
              <th className='p-2 font-medium'>Site</th>
              <th className='p-2 font-medium'>Before</th>
              <th className='p-2 font-medium'>Main&apos;s classes · idle / pressed</th>
              <th className='p-2 font-medium'>Package Toggle · idle / pressed</th>
            </tr>
          </thead>
          <tbody>
            {g.sites.map(s => (
              <Row key={`${s.file}`} site={s} />
            ))}
          </tbody>
        </table>
      </section>
    ))}
  </div>
);
