import { ReactElement, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, Users } from 'lucide-react';
import type { DeskAgentHours } from '@xyne/shared';
import { useDeskAgentHours } from '../../../hooks/useDeskMetrics';
import { getApiErrorMessage } from '../../../utils/apiError';
import { cn } from '../../../utils/classNames';
import { DatePicker } from '../../ui/DatePicker/DatePicker';

const CARD = 'rounded-[12px] border border-desk-border dark:border-border';
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const BAR_AREA_PX = 140;

type AgentRow = DeskAgentHours['agents'][number];

const startOfDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const hourLabel = (hour: number): string => String(hour).padStart(2, '0');

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

const agentName = (agent: AgentRow): string =>
  agent.userId === null ? 'Automation' : (agent.name ?? 'Unknown');

/** An earlier day's total beside today's, with which way today moved from it. */
const Earlier = ({ value, today }: { value: number; today: number }): ReactElement => (
  <span className='inline-flex items-center justify-end gap-0.5 tabular-nums text-muted-foreground'>
    {value}
    {today > value && (
      <ArrowUp size={11} className='text-emerald-600' aria-label='today is higher' />
    )}
    {today < value && (
      <ArrowDown size={11} className='text-destructive' aria-label='today is lower' />
    )}
  </span>
);

const Tile = ({
  value,
  label,
  detail,
}: {
  value: string;
  label: string;
  detail?: ReactElement | string | undefined;
}): ReactElement => (
  <div className={cn(CARD, 'flex flex-col gap-0.5 p-4')}>
    <span className='text-2xl font-semibold tabular-nums text-foreground'>{value}</span>
    <span className='text-xs text-foreground'>{label}</span>
    {detail && <span className='text-[11px] text-muted-foreground'>{detail}</span>}
  </div>
);

/**
 * "Live board" tab of a desk's metrics: tickets resolved or closed on one day, by agent and by
 * hour of the viewer's day, against one day and seven days earlier.
 */
export const DeskLiveBoardTab = ({
  channelId,
  onAgentClick,
  deskPicker,
}: {
  channelId: string;
  /** Opens the Overview's ticket table with this agent preselected. Left out for another desk. */
  onAgentClick?: (userId: string) => void;
  /** The desk switcher, shown at the start of the toolbar. */
  deskPicker?: ReactNode;
}): ReactElement => {
  const [day, setDay] = useState(() => startOfDay(new Date()));
  const today = startOfDay(new Date());
  const isToday = day.getTime() === today.getTime();
  const { data, error, isLoading, isFetching, refetch, dataUpdatedAt } = useDeskAgentHours(
    channelId,
    day.getTime(),
    isToday,
  );

  const board = useMemo(() => {
    const agents = data?.agents ?? [];
    const people = agents.filter(agent => agent.userId !== null && agent.total > 0);
    const teamHours = HOURS.map(hour => sum(agents.map(agent => agent.hours[hour] ?? 0)));
    const total = sum(teamHours);
    const busiestCount = Math.max(0, ...teamHours);
    return {
      agents,
      people,
      teamHours,
      total,
      previousDay: sum(agents.map(agent => agent.previousDayTotal)),
      previousWeek: sum(agents.map(agent => agent.previousWeekTotal)),
      busiestCount,
      busiestHour: busiestCount > 0 ? teamHours.indexOf(busiestCount) : null,
      topAgent: people[0],
      busiestCell: Math.max(0, ...agents.flatMap(agent => agent.hours)),
    };
  }, [data]);

  const dayLabel = day.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const toolbar = (
    <div className='flex flex-wrap items-center justify-between gap-2'>
      <div className='flex flex-wrap items-center gap-3'>
        {deskPicker}
        <div className='w-[170px]'>
          <DatePicker
            selectedDate={day}
            onSelect={date => date && setDay(startOfDay(date))}
            maxDate={today}
            showClearButton={false}
          />
        </div>
        <p className='text-xs text-muted-foreground'>
          Tickets resolved or closed on {dayLabel}, counted once per ticket for whoever closed it.
          Hours are in {timezone}.
        </p>
      </div>
      <div className='flex items-center gap-2 text-xs text-muted-foreground'>
        {dataUpdatedAt > 0 && (
          <span>
            {isToday ? 'Live · ' : ''}read{' '}
            {new Date(dataUpdatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </span>
        )}
        <button
          type='button'
          onClick={() => void refetch()}
          disabled={isFetching}
          className={cn(
            'flex items-center gap-1.5 rounded-md border border-desk-border px-2 py-1 font-medium transition-colors dark:border-border',
            isFetching ? 'cursor-wait opacity-50' : 'hover:bg-muted hover:text-foreground',
          )}
          data-track-category='DeskMetrics'
          data-track-name='RefreshLiveBoard'
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
          Refresh
        </button>
      </div>
    </div>
  );

  if (isLoading) {
    return (
      <div className='flex flex-col gap-4'>
        {toolbar}
        <div className='flex animate-pulse flex-col gap-4'>
          <div className='h-20 rounded-[12px] bg-muted/60' />
          <div className='h-[220px] rounded-[12px] bg-muted/60' />
          <div className='h-[260px] rounded-[12px] bg-muted/60' />
        </div>
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className='flex flex-col gap-4'>
        {toolbar}
        <div className={cn(CARD, 'flex flex-col items-center gap-2 py-12 text-center')}>
          <p className='text-sm text-foreground'>
            {getApiErrorMessage(error, "Couldn't load the live board.")}
          </p>
          <button
            type='button'
            onClick={() => void refetch()}
            className='rounded-[10px] border border-desk-accent bg-desk-accent px-3 py-1.5 text-sm font-medium text-white shadow-xs hover:opacity-90'
            data-track-category='DeskMetrics'
            data-track-name='RetryLiveBoard'
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (board.agents.length === 0) {
    return (
      <div className='flex flex-col gap-4'>
        {toolbar}
        <div
          className={cn(
            CARD,
            'flex flex-col items-center justify-center gap-2 border-dashed py-16 text-center',
          )}
        >
          <Users size={28} className='text-muted-foreground/70' />
          <p className='text-sm font-medium text-foreground'>
            No tickets were resolved or closed on {dayLabel}
          </p>
          <p className='max-w-[420px] text-xs text-muted-foreground'>
            Nor on the day before or the same day a week earlier. Pick another day to compare.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-4'>
      {toolbar}

      <div className='grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5'>
        <Tile
          value={String(board.total)}
          label='Tickets closed'
          detail={
            <>
              <Earlier value={board.previousDay} today={board.total} /> closed the day before
            </>
          }
        />
        <Tile value={String(board.people.length)} label='Agents who worked' />
        <Tile
          value={
            board.people.length > 0
              ? (sum(board.people.map(agent => agent.total)) / board.people.length).toFixed(1)
              : '—'
          }
          label='Average per agent'
        />
        <Tile
          value={board.busiestHour !== null ? `${hourLabel(board.busiestHour)}:00` : '—'}
          label='Busiest hour'
          detail={board.busiestHour !== null ? `${board.busiestCount} closed` : undefined}
        />
        <Tile
          value={board.topAgent ? agentName(board.topAgent) : '—'}
          label='Top agent'
          detail={board.topAgent ? `${board.topAgent.total} closed` : undefined}
        />
      </div>

      <section className={cn(CARD, 'p-4')}>
        <h3 className='mb-3 text-sm font-semibold text-foreground'>Team, hour by hour</h3>
        <div className='flex items-end gap-1'>
          {HOURS.map(hour => {
            const count = board.teamHours[hour] ?? 0;
            return (
              <div key={hour} className='flex min-w-0 flex-1 flex-col items-center gap-1'>
                <span className='text-[11px] tabular-nums text-muted-foreground'>
                  {count > 0 ? count : ''}
                </span>
                <div
                  className={cn(
                    'w-full rounded-t-[4px]',
                    hour === board.busiestHour ? 'bg-warning' : 'bg-desk-accent',
                  )}
                  style={{
                    height: count > 0 ? Math.max(3, (count / board.busiestCount) * BAR_AREA_PX) : 0,
                  }}
                />
                <span className='text-[11px] tabular-nums text-muted-foreground'>
                  {hourLabel(hour)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section className={cn(CARD, 'p-4')}>
        <h3 className='text-sm font-semibold text-foreground'>Agent × hour</h3>
        <p className='mb-3 mt-1 text-xs text-muted-foreground'>
          Darker = more tickets closed in that hour. D-1 is the day before, D-7 the same day a week
          earlier.
        </p>
        <div className='overflow-x-auto'>
          <table className='w-full min-w-[980px] border-separate border-spacing-0 text-xs'>
            <thead>
              <tr className='text-muted-foreground'>
                <th className='px-2 py-1.5 text-left font-medium'>Agent</th>
                <th className='px-2 py-1.5 text-right font-medium'>Total</th>
                <th className='px-2 py-1.5 text-right font-medium'>D-1</th>
                <th className='px-2 py-1.5 text-right font-medium'>D-7</th>
                {HOURS.map(hour => (
                  <th key={hour} className='w-7 px-0 py-1.5 text-center font-medium tabular-nums'>
                    {hourLabel(hour)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className='bg-muted/30 font-medium text-foreground'>
                <td className='px-2 py-1.5'>All agents</td>
                <td className='px-2 py-1.5 text-right tabular-nums'>{board.total}</td>
                <td className='px-2 py-1.5 text-right'>
                  <Earlier value={board.previousDay} today={board.total} />
                </td>
                <td className='px-2 py-1.5 text-right'>
                  <Earlier value={board.previousWeek} today={board.total} />
                </td>
                {HOURS.map(hour => (
                  <td key={hour} className='px-0 py-1.5 text-center tabular-nums'>
                    {board.teamHours[hour] || '·'}
                  </td>
                ))}
              </tr>
              {board.agents.map(agent => (
                <tr key={agent.userId ?? 'automation'}>
                  <td className='border-t border-desk-border px-2 py-1.5 dark:border-border'>
                    {onAgentClick && agent.userId !== null && agent.total > 0 ? (
                      <button
                        type='button'
                        onClick={() => onAgentClick(agent.userId as string)}
                        title="Show this agent's tickets"
                        className='text-left font-medium text-foreground hover:text-desk-accent'
                        data-track-category='DeskMetrics'
                        data-track-name='OpenAgentTicketsFromLiveBoard'
                      >
                        {agentName(agent)}
                      </button>
                    ) : (
                      <span className='font-medium text-foreground'>{agentName(agent)}</span>
                    )}
                    {agent.groupName && (
                      <span className='block max-w-[180px] truncate text-[11px] text-muted-foreground'>
                        {agent.groupName}
                      </span>
                    )}
                  </td>
                  <td className='border-t border-desk-border px-2 py-1.5 text-right font-medium tabular-nums text-foreground dark:border-border'>
                    {agent.total}
                  </td>
                  <td className='border-t border-desk-border px-2 py-1.5 text-right dark:border-border'>
                    <Earlier value={agent.previousDayTotal} today={agent.total} />
                  </td>
                  <td className='border-t border-desk-border px-2 py-1.5 text-right dark:border-border'>
                    <Earlier value={agent.previousWeekTotal} today={agent.total} />
                  </td>
                  {HOURS.map(hour => {
                    const count = agent.hours[hour] ?? 0;
                    const strength = count > 0 ? 0.2 + 0.8 * (count / board.busiestCell) : 0;
                    return (
                      <td
                        key={hour}
                        className='border-t border-desk-border p-0 text-center tabular-nums dark:border-border'
                      >
                        {count > 0 ? (
                          <span className='relative block py-1.5'>
                            <span
                              className='absolute inset-0 bg-desk-accent'
                              style={{ opacity: strength }}
                            />
                            <span
                              className={cn(
                                'relative',
                                strength > 0.55 ? 'text-white' : 'text-foreground',
                              )}
                            >
                              {count}
                            </span>
                          </span>
                        ) : (
                          <span className='text-muted-foreground/50'>·</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
