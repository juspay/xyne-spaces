import { ReactElement, ReactNode } from 'react';
import { Button } from '@xyne/ui/components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { cn } from '@/utils/classNames';
import {
  CANVASES,
  Canvas,
  CodeBlock,
  ControlGroup,
  PreviewCanvas,
  SelectControl,
} from '../controls';

/**
 * Shared page shell for the component playgrounds added from a migration plan (Badge, Kbd,
 * Skeleton, …): a live preview with its code, a settings column, and one tabbed section below.
 * With "Dashboard usage" on, the preview sits next to today's dashboard version and the sections
 * switch to the plan's inventory of looks, its open decisions and the color tokens.
 */

export interface Section {
  id: string;
  label: string;
  content: ReactNode;
}

export const PlaygroundShell = ({
  compare,
  canvas,
  onCanvas,
  preview,
  code,
  dashboardPreview,
  dashboardLabel,
  settings,
  onReset,
  sections,
  compareSections,
}: {
  compare: boolean;
  canvas: Canvas;
  onCanvas: (c: Canvas) => void;
  preview: ReactNode;
  code: string;
  /** Today's dashboard version, shown beside the preview when comparing. */
  dashboardPreview: ReactNode;
  dashboardLabel: string;
  settings: ReactNode;
  onReset: () => void;
  sections: Section[];
  compareSections: Section[];
}): ReactElement => {
  const shown = compare ? compareSections : sections;
  return (
    <div className='grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]'>
      <div className='flex min-w-0 flex-col gap-6'>
        <section className='flex flex-col gap-3'>
          {compare ? (
            <div className='grid grid-cols-1 gap-3 lg:grid-cols-2'>
              <Labelled label='@xyne/ui'>
                <PreviewCanvas canvas={canvas}>{preview}</PreviewCanvas>
              </Labelled>
              <Labelled label={dashboardLabel}>
                <PreviewCanvas canvas={canvas}>{dashboardPreview}</PreviewCanvas>
              </Labelled>
            </div>
          ) : (
            <PreviewCanvas canvas={canvas}>{preview}</PreviewCanvas>
          )}
          <CodeBlock code={code} />
        </section>

        {/* Everything below the preview lives in one tabbed section, so nothing needs a long scroll */}
        <Tabs key={compare ? 'compare' : 'single'} defaultValue={shown[0]?.id}>
          <TabsList
            variant='line'
            className='w-full justify-start gap-4 shadow-[inset_0_-1px_0_0_--theme(--color-border)]'
          >
            {shown.map(sec => (
              <TabsTrigger key={sec.id} value={sec.id} className='flex-none px-0'>
                {sec.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {shown.map(sec => (
            <TabsContent key={sec.id} value={sec.id} className='pt-3'>
              {sec.content}
            </TabsContent>
          ))}
        </Tabs>
      </div>

      <div className='flex h-fit flex-col gap-4 xl:sticky xl:top-[calc(var(--playground-header-h,0px)+1rem)] xl:max-h-[calc(100vh-var(--playground-header-h,0px)-2rem)] xl:overflow-y-auto'>
        <aside className='shrink-0 overflow-hidden rounded-lg border border-border bg-background'>
          <div className='flex items-center justify-between border-b border-border px-4 py-3'>
            <span className='text-sm font-semibold text-foreground'>Settings</span>
            <Button variant='ghost' onClick={onReset}>
              Reset
            </Button>
          </div>
          {settings}
          <ControlGroup title='Canvas'>
            <SelectControl
              label='background'
              value={canvas}
              options={CANVASES}
              onChange={onCanvas}
            />
          </ControlGroup>
        </aside>
      </div>
    </div>
  );
};

const Labelled = ({ label, children }: { label: string; children: ReactNode }): ReactElement => (
  <div className='flex min-w-0 flex-col gap-1.5'>
    <span className='text-xs font-medium text-muted-foreground'>{label}</span>
    {children}
  </div>
);

// ---- Dashboard usage: the plan's inventory of looks ---------------------------------------------

export interface Look {
  id: string;
  name: string;
  /** Where it appears today: counts and file:line from the plan. */
  where: string;
  /** Today's look, drawn with the dashboard's own component or its exact classes. */
  today: ReactNode;
  /** The same look on the @xyne/ui component, as the plan maps it. */
  planned: ReactNode;
  /** The mapping in code form, e.g. variant='secondary' className='h-[22px]'. */
  mapping: string;
  note?: string;
  /** The mapping depends on a decision that isn't made yet. */
  undecided?: boolean;
  /** The variant this look moves to, once decided; adds a "→ variant" column. */
  variant?: string;
  /** The migration batch that moved these sites; the Today column then shows the shipped code. */
  migrated?: string;
}

export const LooksTable = ({
  looks,
  plannedLabel = 'On @xyne/ui, as planned',
  todayLabel = 'Today',
}: {
  looks: readonly Look[];
  plannedLabel?: string;
  /** Header of the first look column; "Before" once a batch has migrated the sites. */
  todayLabel?: string;
}): ReactElement => (
  <div className='overflow-x-auto rounded-lg border border-border' data-inspect-root>
    <table className='w-full border-collapse text-xs'>
      <thead>
        <tr className='bg-muted/50 text-muted-foreground'>
          <th className='px-3 py-2 text-left font-medium'>Look</th>
          <th className='px-3 py-2 text-left font-medium'>{todayLabel}</th>
          {looks.some(l => l.variant) && (
            <th className='px-3 py-2 text-left font-medium whitespace-nowrap'>→ variant</th>
          )}
          <th className='px-3 py-2 text-left font-medium'>{plannedLabel}</th>
          <th className='px-3 py-2 text-left font-medium'>Mapping</th>
        </tr>
      </thead>
      <tbody>
        {looks.map(l => (
          <tr key={l.id} className='border-t border-border align-top'>
            <td className='max-w-64 px-3 py-3'>
              <div className='flex flex-col gap-1'>
                <span className='font-medium text-foreground'>
                  {l.name}
                  {l.undecided && (
                    <span className='ml-1.5 rounded-full bg-status-pending/10 px-1.5 py-px text-[10px] font-medium text-status-pending'>
                      undecided
                    </span>
                  )}
                  {l.migrated && (
                    <span className='ml-1.5 rounded-full bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground'>
                      migrated · {l.migrated}
                    </span>
                  )}
                </span>
                <span className='text-muted-foreground'>{l.where}</span>
              </div>
            </td>
            <td className='px-3 py-3'>
              <div className='flex min-h-8 flex-wrap items-center gap-2'>{l.today}</div>
            </td>
            {looks.some(x => x.variant) && (
              <td className='px-3 py-3'>
                <div className='flex min-h-8 items-center'>
                  <code className='rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground'>
                    {l.variant ?? '–'}
                  </code>
                </div>
              </td>
            )}
            <td className='px-3 py-3'>
              <div className='flex min-h-8 flex-wrap items-center gap-2'>{l.planned}</div>
            </td>
            <td className='max-w-72 px-3 py-3'>
              <code className='text-[11px] break-words text-foreground'>{l.mapping}</code>
              {l.note && <div className='mt-1 text-muted-foreground'>{l.note}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

// ---- Decisions ---------------------------------------------------------------------------------

export interface Decision {
  title: string;
  detail?: ReactNode;
  /** An active or selected color: the user decides these, never a session. */
  activeColor?: boolean;
  options: { label: string; preview?: ReactNode; note?: string }[];
  /** Optional: "ruled" once the user decided, "open" while waiting. Left out, no state is shown. */
  state?: 'open' | 'ruled' | undefined;
  /** Optional: the label of the option that was picked, marked when ruled. */
  picked?: string | undefined;
}

const decisionsHeader = (items: readonly Decision[]): string => {
  const open = items.filter(d => d.state === 'open').length;
  const ruled = items.filter(d => d.state === 'ruled').length;
  if (open === 0 && ruled === 0) return 'Each option is drawn so it can be compared.';
  if (open === 0)
    return 'All decided. The picked option is marked; the others stay drawn for reference.';
  return `${open} open, ${ruled} decided. An open decision has no default until the user picks.`;
};

export const DecisionList = ({ items }: { items: readonly Decision[] }): ReactElement => (
  <div className='flex flex-col gap-3'>
    <p className='text-xs text-muted-foreground'>{decisionsHeader(items)}</p>
    {items.map(d => (
      <div key={d.title} className='flex flex-col gap-3 rounded-lg border border-border p-4'>
        <div className='flex flex-col gap-1'>
          <span className='flex flex-wrap items-center gap-2 text-sm font-medium text-foreground'>
            {d.title}
            {d.state && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-px text-[10px] font-medium',
                  d.state === 'open'
                    ? 'bg-status-pending/10 text-status-pending'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                {d.state === 'open' ? 'Open' : 'Decided'}
              </span>
            )}
            {d.activeColor && d.state !== 'ruled' && (
              <span className='rounded-full bg-status-pending/10 px-1.5 py-px text-[10px] font-medium text-status-pending'>
                active colour · ask the user
              </span>
            )}
          </span>
          {d.detail && <span className='text-xs text-muted-foreground'>{d.detail}</span>}
        </div>
        <div
          className={cn('grid gap-3', d.options.length > 1 && 'sm:grid-cols-2 lg:grid-cols-3')}
          data-inspect-root
        >
          {d.options.map(o => {
            const isPicked = d.state === 'ruled' && d.picked === o.label;
            return (
              <div
                key={o.label}
                className={cn(
                  'flex flex-col gap-2 rounded-md bg-muted/40 p-3',
                  isPicked && 'ring-1 ring-foreground/40',
                )}
              >
                <span className='text-xs font-medium text-foreground'>
                  {o.label}
                  {isPicked && (
                    <span className='ml-1.5 font-normal text-muted-foreground'>· picked</span>
                  )}
                </span>
                {o.preview && <div className='flex flex-wrap items-center gap-2'>{o.preview}</div>}
                {o.note && <span className='text-xs text-muted-foreground'>{o.note}</span>}
              </div>
            );
          })}
        </div>
      </div>
    ))}
  </div>
);

/** A titled block inside a section. */
export const Block = ({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}): ReactElement => (
  <section className='flex flex-col gap-3'>
    <div>
      <h2 className='text-sm font-semibold text-foreground'>{title}</h2>
      {description && <p className='text-xs text-muted-foreground'>{description}</p>}
    </div>
    {children}
  </section>
);
