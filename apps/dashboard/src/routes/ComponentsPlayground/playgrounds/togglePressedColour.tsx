import { ReactElement, ReactNode } from 'react';
import { Bold, Mic, PanelRight, Pin } from 'lucide-react';
import { Toggle } from '@xyne/ui/components/toggle';
import { cn } from '@/utils/classNames';

/**
 * Toggle sites whose pressed look was a colour (coral, blue, red or a coloured icon) and is now the
 * neutral `bg-muted` fill. Source: "Pressed colour changes" on the Toggle plan
 * (https://claude.ai/artifact/LMvTHoYyLqvuh4GKaqc6TN#review). File:line values were re-read from the current tree on 22 Dec (the line of each `<Toggle`). The old classes are redrawn here, not imported.
 */

export type Site = {
  label: string;
  file: string;
  screen: string;
  /** What the pressed look was. */
  before: string;
  /** Old classes for the idle and pressed samples. */
  base: string;
  on: string;
  icon: ReactNode;
  text?: string;
  variant?: 'default' | 'outline';
  size?: 'icon-sm' | 'sm';
};

const BTN = 'inline-flex shrink-0 items-center justify-center cursor-default';
const ICO = 'size-4';

const TOOLBAR = `${BTN} h-7 w-7 rounded text-muted-foreground`;
const TOOLBAR_ON = 'bg-muted text-primary';
const GHOST6 = `${BTN} h-7 w-7 rounded-md text-muted-foreground`;
const TEXT8 = `${BTN} h-8 gap-1 rounded-md px-2.5 text-xs`;

const toolbar = (label: string, file: string, screen: string): Site => ({
  label,
  file,
  screen,
  before: 'grey fill, coral icon',
  base: TOOLBAR,
  on: TOOLBAR_ON,
  icon: <Bold className={ICO} />,
  size: 'icon-sm',
});

export type Group = { id: string; title: string; note: string; sites: Site[]; unplaced?: string };

const ANNOTATE: Site = {
  label: 'Annotate / Stop picking',
  file: 'components/workspaceItems/annotate/AnnotateBox.tsx:87',
  screen: 'Workspace item annotate',
  before: 'solid coral, white ink (28×28, r6)',
  base: GHOST6,
  on: 'bg-primary text-primary-foreground',
  icon: <Pin className={ICO} />,
  size: 'icon-sm',
};
const diff = (file: string, screen: string): Site => ({
  label: 'Diff',
  file,
  screen,
  before: 'rest: grey fill (now none); on: solid coral, white ink (66×32, r6)',
  base: `${TEXT8} bg-muted text-foreground`,
  on: 'bg-primary text-primary-foreground',
  icon: null,
  text: 'Diff',
  size: 'sm',
});
const COMPARE: Site = {
  label: 'Compare how results ranked',
  file: 'components/Chat/SearchResults/SearchResults.tsx:1546',
  screen: 'Search results',
  before: 'solid coral (bg-primary), white ink; no aria-pressed (93×26, r6)',
  base: `${TEXT8} h-6 text-muted-foreground`,
  on: 'bg-primary text-primary-foreground',
  icon: null,
  text: 'Compare',
  size: 'sm',
};
const streams = (label: string, line: number): Site => ({
  label,
  file: `components/Streams/components/StreamColumn/StreamColumn.tsx:${line}`,
  screen: 'Streams column header',
  before: 'transparent fill, coral icon (26×26, r6)',
  base: `${BTN} size-[26px] rounded-md text-muted-foreground`,
  on: 'text-primary',
  icon: <Pin className={ICO} />,
  size: 'icon-sm',
});

export const GROUPS: Group[] = [
  {
    id: 'g1',
    title: 'G1 · Coral icon on a grey fill → ink on the neutral fill',
    note: '35 sites (composer 11, compact toolbar 3, mobile 10, email 11). The grey fill stays; only the icon colour goes.',
    unplaced:
      'The compact variant has three buttons of its own: Task list (514), Quote (529) and Insert image (366, a ghost Button with aria-expanded, so a search for Toggle tags misses it). Lines are the `<Toggle` tag; the Toggle plan cites the `pressed` prop line, one or two lower.',
    sites: [
      ...[
        ['Bold', 222],
        ['Italic', 236],
        ['Underline', 249],
        ['Strikethrough', 262],
        ['Highlight', 276],
        ['Inline code', 309],
        ['Code block', 323],
        ['Insert link', 343],
        ['Quote', 466],
        ['Bullet list', 480],
        ['Numbered list', 493],
      ].map(([n, l]) =>
        toolbar(
          `Composer · ${String(n)}`,
          `components/ui/EditorToolbar/EditorToolbar.tsx:${l}`,
          'Chat composer formatting',
        ),
      ),
      ...[
        ['Task list', 514],
        ['Quote', 529],
      ].map(([n, l]) =>
        toolbar(
          `Compact · ${String(n)}`,
          `components/ui/EditorToolbar/EditorToolbar.tsx:${l}`,
          'Compact toolbar (compact variant only)',
        ),
      ),
      {
        ...toolbar(
          'Compact · Insert image',
          'components/ui/EditorToolbar/EditorToolbar.tsx:366',
          'Compact toolbar (a ghost Button with aria-expanded, not a Toggle)',
        ),
        before:
          'grey fill when open, coral icon (28×28, r4); a Button, so it joins the Toggle look',
      },
      ...[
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
      ].map(([n, l]) =>
        toolbar(
          `Mobile · ${String(n)}`,
          `components/ui/EditorToolbar/MobileEditorToolbar.tsx:${l}`,
          'Chat composer formatting (mobile)',
        ),
      ),
      ...[
        ['Bold', 432],
        ['Italic', 444],
        ['Underline', 456],
        ['Strikethrough', 468],
        ['Align left', 574],
        ['Align center', 586],
        ['Align right', 598],
        ['Bullet list', 613],
        ['Numbered list', 626],
        ['Quote', 639],
        ['Insert link', 658],
      ].map(([n, l]) =>
        toolbar(
          `Email · ${String(n)}`,
          `components/xyne-desk/EmailEditor/EmailEditorToolbar.tsx:${l}`,
          'Desk email editor',
        ),
      ),
    ],
  },
  {
    id: 'g2',
    title: 'G2 · Solid coral fill → neutral fill',
    note: '4 sites. Pressed was solid coral with white ink. Canvas Diff also changes at rest, from a grey fill to none.',
    sites: [
      COMPARE,
      diff('components/Canvas/CanvasScreen/CanvasScreen.tsx:1734', 'Canvas'),
      diff('components/Canvas/CanvasTab/CanvasTab.tsx:1334', 'Canvas tab'),
      ANNOTATE,
    ],
  },
  {
    id: 'g3',
    title: 'G3 · Coral icon with no fill → neutral fill',
    note: '2 sites (Streams). Pressed was only a coral icon on a transparent fill.',
    sites: [streams('Enter / Exit focus mode', 525), streams('Pin / Unpin column', 899)],
  },
  {
    id: 'g4',
    title: 'G4 · Coral tint plus border → neutral fill',
    note: '1 site.',
    sites: [
      {
        label: 'Publish / Unpublish to channel',
        file: 'components/BarCustomize/AppPickerDialog.tsx:243',
        screen: 'Bar customise · app picker',
        before: 'coral tint with a coral border (28×28, r6)',
        base: `${GHOST6} border border-border`,
        on: 'border-primary bg-primary/10 text-primary',
        icon: <PanelRight className={ICO} />,
        variant: 'outline',
        size: 'icon-sm',
      },
    ],
  },
  {
    id: 'g5',
    title: 'G5 · Blue tint plus border → neutral fill',
    note: '1 site. Measured blue, not coral.',
    sites: [
      {
        label: 'Chat panel',
        file: 'components/DynamicDashboard/DynamicDashboardScreen.tsx:288',
        screen: 'Dynamic dashboard',
        before: 'off white; on ≈10% blue tint with a blue border (75×32, r8)',
        base: `${TEXT8} border border-border bg-background text-foreground`,
        on: 'border-[rgb(43,127,255)] bg-[rgb(43,127,255)]/10 text-foreground',
        icon: null,
        text: 'Chat',
        variant: 'outline',
        size: 'sm',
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
        screen: 'Error report modal (Electron only)',
        before: 'action-colour border and ink while recording',
        base: `${TEXT8} border border-border text-muted-foreground`,
        on: 'border-action-primary text-action-primary',
        icon: <Mic className={ICO} />,
        variant: 'outline',
        size: 'sm',
      },
    ],
  },
  {
    id: 'g7',
    title: 'G7 · Indigo tint → neutral fill',
    note: '1 site. Measured indigo: fill rgb(238,240,251), ink rgb(68,91,178).',
    sites: [
      {
        label: 'Turn on / off exact search ("ab")',
        file: 'components/Tickets/TicketsHeader/TicketSearchInput.tsx:70',
        screen: 'Tickets header search',
        before: 'on: pale indigo fill, indigo ink (33×18, r4)',
        base: `${BTN} h-[18px] rounded px-1 text-[10px] text-muted-foreground`,
        on: 'bg-[rgb(238,240,251)] text-[rgb(68,91,178)]',
        icon: null,
        text: 'ab',
        size: 'sm',
      },
    ],
  },
  {
    id: 'g8',
    title: 'G8 · Red tint → neutral fill',
    note: '1 site.',
    sites: [
      {
        label: 'problems only',
        file: 'components/Voice/DiagnosePanel.tsx:211',
        screen: 'Voice debugger (dev voice mode)',
        before: 'on: destructive (red) tint',
        base: `${TEXT8} h-6 text-muted-foreground`,
        on: 'bg-[rgb(239,68,68)]/10 text-[rgb(239,68,68)]',
        icon: null,
        text: 'Problems only',
        size: 'sm',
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
        <Toggle variant={site.variant ?? 'default'} size={site.size ?? 'icon-sm'} aria-label='idle'>
          {site.icon}
          {site.text}
        </Toggle>
        <Toggle
          variant={site.variant ?? 'default'}
          size={site.size ?? 'icon-sm'}
          pressed
          aria-label='pressed'
        >
          {site.icon}
          {site.text}
        </Toggle>
      </div>
    </td>
  </tr>
);

export const PressedColourTab = (): ReactElement => (
  <div className='flex flex-col gap-6'>
    <p className='text-xs text-muted-foreground'>
      46 sites whose pressed look was a colour and is now the neutral <code>bg-muted</code> fill, in
      the Toggle plan&apos;s 8 groups by look (G1 to G8), colours as measured there. Each row draws
      the old classes (idle, pressed) next to the package Toggle (idle, pressed). Old looks are
      redrawn from the plan&apos;s measurements, not captured from the app. This tab lists 45; G1 is
      one short (see its note).
    </p>
    {GROUPS.map(g => (
      <section key={g.id} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium text-foreground'>
          {g.title} <span className='text-muted-foreground'>· {g.sites.length}</span>
        </h3>
        <p className='text-xs text-muted-foreground'>{g.note}</p>
        {g.unplaced && <p className='text-xs text-foreground'>{g.unplaced}</p>}
        <table className='w-full border-collapse text-left text-xs'>
          <thead>
            <tr className='border-b border-border text-[10px] uppercase text-muted-foreground'>
              <th className='p-2 font-medium'>Site</th>
              <th className='p-2 font-medium'>Before</th>
              <th className='p-2 font-medium'>Old classes · idle / pressed</th>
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
