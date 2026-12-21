import type { ReactElement } from 'react';
import { cn } from '../../../utils/classNames';
import { SparkleMark } from '../MeetingAskTray';
import { TaskSheetCallFilter } from './TaskSheetCallFilter';
import type { Action, TaskSheetState } from './useTaskSheet';

const EASE_OUT = 'ease-[cubic-bezier(0.23,1,0.32,1)]';
/** On-screen movement (a segment resizing), not an entrance: ease-in-out. */
const EASE_IN_OUT = 'ease-[cubic-bezier(0.77,0,0.175,1)]';

interface Status {
  key: string;
  label: string;
  count: number;
  /** The bar segment and its legend swatch. */
  swatch: string;
  /** Counts that need you now read red. */
  urgent?: boolean;
}

/** Everything in view, split the way the list is: done, then open by how soon it's due. */
function statuses(sheet: TaskSheetState): Status[] {
  const due = (match: (action: Action) => boolean): number => sheet.pending.filter(match).length;
  return [
    { key: 'done', label: 'Done', count: sheet.completed.length, swatch: 'bg-foreground' },
    {
      key: 'overdue',
      label: 'Overdue',
      count: due(a => a.due !== null && a.due < 0),
      swatch: 'bg-destructive',
      urgent: true,
    },
    {
      key: 'today',
      label: 'Today',
      count: due(a => a.due === 0),
      swatch: 'bg-destructive/35',
      urgent: true,
    },
    {
      key: 'week',
      label: 'Upcoming',
      count: due(a => a.due !== null && a.due > 0),
      swatch: 'bg-muted-foreground/45',
    },
    { key: 'none', label: 'No date', count: due(a => a.due === null), swatch: 'bg-foreground/10' },
  ];
}

/**
 * One bar for the whole list, split by status, with the numbers underneath. Segments resize
 * (not re-render) when a task moves between them, and a changed number settles in rather than
 * snapping, so finishing a task visibly moves it from red to done.
 */
function StatusBar({ sheet }: { sheet: TaskSheetState }): ReactElement {
  const all = statuses(sheet);
  const total = all.reduce((sum, status) => sum + status.count, 0);

  return (
    <div className='pb-3'>
      <div
        role='img'
        aria-label={all.map(s => `${s.count} ${s.label.toLowerCase()}`).join(', ')}
        className='flex h-1.5 gap-[3px]'
      >
        {all
          .filter(status => status.count > 0)
          .map(status => (
            <span
              key={status.key}
              style={{ flexGrow: status.count }}
              className={cn(
                'min-w-1.5 basis-0 rounded-full transition-[flex-grow] duration-300 motion-reduce:transition-none',
                EASE_IN_OUT,
                status.swatch,
              )}
            />
          ))}
        {total === 0 && <span className='flex-1 rounded-full bg-foreground/10' />}
      </div>
      <dl className='mt-2.5 flex'>
        {all.map(status => (
          <div
            key={status.key}
            className='flex min-w-0 flex-1 flex-col-reverse border-l border-border pl-3 first:border-l-0 first:pl-0'
          >
            <dt className='mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground'>
              <span
                aria-hidden='true'
                className={cn('h-[3px] w-2.5 shrink-0 rounded-full', status.swatch)}
              />
              <span className='truncate'>{status.label}</span>
            </dt>
            <dd
              key={status.count}
              className={cn(
                'text-[15px] font-semibold leading-5 tabular-nums transition-[opacity,transform] duration-200',
                EASE_OUT,
                'starting:translate-y-0.5 starting:opacity-0 motion-reduce:starting:translate-y-0',
                status.urgent && status.count > 0 ? 'text-destructive' : 'text-foreground',
              )}
            >
              {status.count}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The page's header: Meet Bot's star, the name and where it all came from, how much is done and
 * the filter, then the status bar. Only the top row shares a line with Meet Bot's floating
 * sidebar buttons, so only it clears them when the sidebar is closed.
 */
export function TaskSheetHeader({ sheet }: { sheet: TaskSheetState }): ReactElement {
  const total = sheet.pending.length + sheet.completed.length;
  const calls = new Set([...sheet.pending, ...sheet.completed].map(a => a.callId)).size;
  const decisions = sheet.decisions.length;

  return (
    <header data-page-toolbar className='shrink-0 px-6'>
      <div className='flex h-14 items-center gap-3 md:group-data-[sidebar-collapsed]/main:pl-18'>
        <div className='min-w-0'>
          <h2 className='flex items-center gap-1.5 font-semibold leading-6 tracking-[-0.3px] '>
            <SparkleMark className='size-[18px]' />
            <span className='truncate'>Follow-ups</span>
          </h2>
          <p className='truncate text-xs leading-4 text-muted-foreground'>
            From {calls} {calls === 1 ? 'call' : 'calls'}
            {decisions > 0 &&
              ` · ${decisions} ${decisions === 1 ? 'decision' : 'decisions'} on record`}
          </p>
        </div>
        <div className='ml-auto flex shrink-0 items-center gap-3'>
          {total > 0 && (
            <span className='text-[12.5px] tabular-nums text-muted-foreground'>
              <span className='font-semibold text-foreground'>{sheet.completed.length}</span> of{' '}
              {total} done
            </span>
          )}
          <TaskSheetCallFilter sheet={sheet} />
        </div>
      </div>
      <StatusBar sheet={sheet} />
    </header>
  );
}
