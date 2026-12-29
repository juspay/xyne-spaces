import { ReactElement } from 'react';
import { Button as UiButton } from '@xyne/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { Badge } from './buttonCompare';
import { Orientation, Size, TabsSettings, Variant } from './tabsModel';

/**
 * Every tab look on live dashboard screens (scan of main, 2026-12-10), each drawn on the @xyne/ui
 * Tabs the way those rows use it at HEAD: a package variant, sometimes plus dashboard classes.
 * Nothing here adds a variant to the package. The counts are main's; the notes say where each
 * look ended up.
 */

interface Look {
  id: string;
  name: string;
  count: number;
  breakdown: string;
  where: string;
  variant: Variant;
  orientation: Orientation;
  list: string;
  trigger: string;
  size?: Size;
  indicator?: string;
  labels: string[];
  note: string;
  fit: 'asPackage' | 'classes' | 'perRow';
}

export const LOOKS: Look[] = [
  {
    id: 'soft',
    name: 'Soft pill, no track',
    count: 25,
    breakdown: '9 dashboard Tabs · 5 Radix Tabs · 11 hand-built',
    where:
      'AI (Control Panel, Digital Twin, Library and its detail pages, Environments, Claw settings), Chat (channel header, channel info, thread panel), SDLC, Calls admin',
    variant: 'default',
    orientation: 'horizontal',
    list: '',
    trigger: '',
    labels: ['Overview', 'Sessions', 'Tools'],
    note: 'Done: the package default at the default size (a 32px tab, 12px padding, 14px text, 8px corners), the ui/Tabs wrapper and every soft row. The Radix rows went with it; the last Radix Tabs (the project page panels) left in d7e8a60aec.',
    fit: 'asPackage',
  },
  {
    id: 'raised',
    name: 'Raised tab on a tinted track',
    count: 11,
    breakdown: '11 hand-built (4 with role="tab")',
    where:
      'Desk metrics, recording detail and layout, spreadsheet sheets, CLI docs, Slack migration, artifact pane, voice signature, user-group assignment, board ticket preview, Ask AI settings',
    variant: 'enclosed',
    orientation: 'horizontal',
    list: '',
    trigger: '',
    labels: ['Overview', 'Agents', 'By desk'],
    note: 'Done: the package enclosed variant (shadcn’s original default), each row at the nearest package size, xs to xl.',
    fit: 'asPackage',
  },
  {
    id: 'sliding',
    name: 'Solid sliding pill (SegmentedToggle used as tabs)',
    count: 5,
    breakdown: '5 SegmentedToggle, all green (default tone)',
    where:
      'Apps marketplace (Apps / Analytics), Claw organization, approver selector, DB visualizer, component preview',
    variant: 'enclosed',
    orientation: 'horizontal',
    size: 'sm',
    list: '',
    trigger: '',
    labels: ['Apps', 'Analytics'],
    note: 'Done, not as proposed here: SegmentedToggle was restyled to the enclosed look (43bc648290) and these rows became enclosed sm Tabs (ad012c5f71), with the sliding pill. The green pill is gone.',
    fit: 'asPackage',
  },
  {
    id: 'underline',
    name: 'Underline on a full-width rule',
    count: 10,
    breakdown: '2 Radix Tabs · 2 role="tab" · 6 hand-built',
    where:
      'Project detail, release detail (×2), note-taker overlay, bookmarks, Apps, screen-share picker, drafts, user-group form, Slack composer image popover',
    variant: 'line',
    orientation: 'horizontal',
    size: 'lg',
    list: 'w-full shadow-[inset_0_-1px_0_0_--theme(--color-border)]',
    trigger: 'flex-none',
    labels: ['Boards', 'Repos', 'Releases'],
    note: 'Done (28a2494189): line lg, tabs flex-none, the 1px rule an inset shadow. Main’s underline colour was primary 7, foreground 1, blue-500 1, gray-300 1; all are primary now.',
    fit: 'classes',
  },
  {
    id: 'vertical',
    name: 'Vertical list in a side panel',
    count: 2,
    breakdown: '2 hand-built',
    where: 'Desk Insights panel, data sources admin modal',
    variant: 'default',
    orientation: 'vertical',
    size: 'lg',
    list: 'w-48',
    trigger: '',
    labels: ['Postgres', 'Clickhouse', 'Xyne Spaces'],
    note: 'Done: Desk Insights is enclosed vertical; the data sources list moved to default lg (e4653a9b24), lost its xyne-gray and hex shadow, and its disabled source keeps the "Coming soon" title (d7e8a60aec). Preferences, Edit app and Desk Settings joined as default lg.',
    fit: 'asPackage',
  },
  {
    id: 'other',
    name: 'One-offs',
    count: 5,
    breakdown: '5 hand-built',
    where:
      'Jira migration preview (emerald chips), Jira use-case row (black pill on a track), WhatsApp bulk actions (sky and rose), Excel sheet selector (solid green), whiteboard pages (on dark canvas)',
    variant: 'enclosed',
    orientation: 'horizontal',
    size: 'lg',
    list: '',
    trigger: 'flex-none',
    labels: ['Issue Migration', 'Move Channel', 'Purge Migration'],
    note: 'Done per row (abc5d30b48): Jira use cases enclosed lg (shown), Jira preview default sm, WhatsApp default lg, Excel sheets line. The whiteboard pages stay hand-built on their dark toolbar.',
    fit: 'perRow',
  },
];

/** Tab-like rows on live screens that aren't tabs: they map to other shadcn components later. */
export const NOT_TABS: { name: string; count: number; maps: string; detail: string }[] = [
  {
    name: 'Segmented controls',
    count: 85,
    maps: 'ToggleGroup (single)',
    detail:
      '18 SegmentedToggle · 2 Radix ToggleGroup (AM/PM) · 3 Radix Tabs used as filters · 2 role="tablist" · 60 hand-built. Date ranges, view modes, form choices.',
  },
  {
    name: 'Toggle groups',
    count: 15,
    maps: 'ToggleGroup (multiple) / Toggle',
    detail: 'Editor toolbars (5), filter chips, days of week, mic/camera.',
  },
  {
    name: 'Navigation',
    count: 12,
    maps: 'Sidebar / NavigationMenu / links',
    detail: 'Settings and admin sidebars, migration sub-routes, desk folders, guide contents.',
  },
  {
    name: 'Other',
    count: 4,
    maps: 'own components',
    detail:
      '2 steppers (RCA phases, Daily Brief dots) the in-app browser tab strip and the cited-documents tab strip.',
  },
];

const FIT: Record<Look['fit'], ReactElement> = {
  asPackage: <Badge tone='real'>Package variant as shipped</Badge>,
  classes: <Badge tone='hand'>Package variant + dashboard classes</Badge>,
  perRow: <Badge tone='hand'>A package variant per row</Badge>,
};

const Specimen = ({ look }: { look: Look }): ReactElement => (
  <Tabs defaultValue={look.labels[0]} orientation={look.orientation}>
    <TabsList
      variant={look.variant}
      size={look.size ?? 'default'}
      className={look.list || undefined}
      {...(look.indicator ? { indicatorClassName: look.indicator } : {})}
    >
      {look.labels.map(l => (
        <TabsTrigger key={l} value={l} className={look.trigger || undefined}>
          {l}
        </TabsTrigger>
      ))}
    </TabsList>
  </Tabs>
);

export const XyneTabLooks = ({
  onLoad,
}: {
  onLoad: (patch: Partial<TabsSettings>) => void;
}): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>
        Tab looks on main (scan of 10 Dec): 58 rows
      </h2>
      <p className='text-xs text-muted-foreground'>
        Live screens only. Each specimen is the @xyne/ui Tabs as those rows use it at HEAD, drawn in
        the current theme. Loading one into the preview is a click; nothing changes on its own.
      </p>
    </div>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>Look</th>
            <th className='px-3 py-2 text-left font-medium'>Specimen on @xyne/ui</th>
            <th className='px-3 py-2 text-left font-medium'>Count</th>
            <th className='px-3 py-2 text-left font-medium'>Where</th>
            <th className='px-3 py-2 text-left font-medium'>Outcome</th>
          </tr>
        </thead>
        <tbody>
          {LOOKS.map(look => (
            <tr key={look.id} className='border-t border-border align-top'>
              <th scope='row' className='px-3 py-3 text-left font-medium text-foreground'>
                {look.name}
              </th>
              <td data-inspect-root className='px-3 py-3'>
                <Specimen look={look} />
              </td>
              <td className='min-w-36 px-3 py-3'>
                <div className='text-base font-semibold text-foreground tabular-nums'>
                  {look.count}
                </div>
                <div className='text-muted-foreground'>{look.breakdown}</div>
              </td>
              <td className='min-w-56 max-w-72 px-3 py-3 text-muted-foreground'>
                {look.where}
                <div className='mt-1 text-foreground'>{look.note}</div>
              </td>
              <td className='max-w-80 px-3 py-3'>
                <div className='flex flex-col items-start gap-1.5'>
                  {FIT[look.fit]}
                  <code className='font-mono text-[11px] text-foreground'>
                    variant=&quot;{look.variant}&quot;
                  </code>
                  {look.list && (
                    <code className='font-mono text-[11px] break-all text-muted-foreground'>
                      list: {look.list}
                    </code>
                  )}
                  {look.trigger && (
                    <code className='font-mono text-[11px] break-all text-muted-foreground'>
                      tab: {look.trigger}
                    </code>
                  )}
                  <UiButton
                    variant='outline'
                    size='xs'
                    onClick={() =>
                      onLoad({
                        variant: look.variant,
                        size: look.size ?? 'default',
                        orientation: look.orientation,
                        listClassName: look.list,
                        triggerClassName: look.trigger,
                        indicatorClassName: look.indicator ?? '',
                      })
                    }
                  >
                    Load into @xyne/ui preview
                  </UiButton>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <div className='overflow-x-auto rounded-lg border border-border'>
      <table className='w-full border-collapse text-xs'>
        <thead>
          <tr className='bg-muted/50 text-muted-foreground'>
            <th className='px-3 py-2 text-left font-medium'>Tab-like, but not tabs: 116 rows</th>
            <th className='px-3 py-2 text-left font-medium'>Count</th>
            <th className='px-3 py-2 text-left font-medium'>Later maps to</th>
            <th className='px-3 py-2 text-left font-medium'>What they are</th>
          </tr>
        </thead>
        <tbody>
          {NOT_TABS.map(n => (
            <tr key={n.name} className='border-t border-border align-top'>
              <th scope='row' className='px-3 py-2 text-left font-medium text-foreground'>
                {n.name}
              </th>
              <td className='px-3 py-2 font-semibold tabular-nums'>{n.count}</td>
              <td className='px-3 py-2 font-mono text-[11px]'>{n.maps}</td>
              <td className='px-3 py-2 text-muted-foreground'>{n.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </section>
);
