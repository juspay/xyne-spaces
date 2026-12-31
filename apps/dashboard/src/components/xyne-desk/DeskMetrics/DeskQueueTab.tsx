import { ReactElement, ReactNode, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Download, Inbox, RefreshCw } from 'lucide-react';
import type { DeskAssignmentAgentRow, DeskAssignmentGroup, TicketPriority } from '@xyne/shared';
import { useDeskAssignmentOverview } from '../../../hooks/useDeskMetrics';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { getApiErrorMessage } from '../../../utils/apiError';
import { cn } from '../../../utils/classNames';
import { formatWaited } from '../../../utils/dateUtils';
import { PriorityGlyph } from '../../Tickets/TicketDetails/TicketHeader';
import { DatePicker } from '../../ui/DatePicker/DatePicker';
import { showDownloadCompleteToast } from '../../../utils/downloadToast';
import {
  TIMELINE_LABEL,
  agentDay,
  downloadAgentDayEventsCsv,
  downloadAgentDaySummaryCsv,
} from './deskQueueTimeline';

const CARD = 'rounded-[12px] border border-desk-border dark:border-border';
const DAY_MS = 24 * 60 * 60 * 1000;

const startOfDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const HEAD_CELL = 'px-4 py-2.5 font-medium text-muted-foreground';
const CSV_BUTTON =
  'flex items-center gap-1.5 rounded-md border border-desk-border px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 dark:border-border';

const titleCase = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();

const awayTime = (seconds: number): string => (seconds > 0 ? formatWaited(seconds * 1000) : '—');

const stateLabel = (agent: DeskAssignmentAgentRow): string => {
  if (agent.state === 'ONLINE') return 'Online';
  if (agent.state === 'OFFLINE') return 'Offline';
  if (agent.state === 'INACTIVE') return 'Switched off';
  return agent.breakUntil
    ? `Break till ${new Date(agent.breakUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : 'Break';
};

const STATE_DOT: Record<DeskAssignmentAgentRow['state'], string> = {
  ONLINE: 'bg-emerald-500',
  BREAK: 'bg-warning',
  OFFLINE: 'bg-muted-foreground/50',
  INACTIVE: 'bg-muted-foreground/50',
};

const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });

/** The day the tab shows: its bounds, and whether it runs up to now. */
interface DayWindow {
  fromMs: number;
  toMs: number;
  endsNow: boolean;
}

const dateTime = (ms: number): string =>
  new Date(ms).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

/** A ticket count that opens the Overview's ticket table for that agent. */
const TicketCount = ({ count, onClick }: { count: number; onClick?: () => void }): ReactElement =>
  count > 0 && onClick ? (
    <button
      type='button'
      onClick={onClick}
      title="Show this agent's tickets"
      className='tabular-nums text-desk-accent hover:underline'
      data-track-category='DeskMetrics'
      data-track-name='OpenAgentTicketsFromQueue'
    >
      {count}
    </button>
  ) : (
    <>{count}</>
  );

/** formatWaited, with seconds for a stretch under a minute (it would read "0m"). */
const periodLength = (ms: number): string =>
  ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : formatWaited(ms);

const AgentRows = ({
  agent,
  maxWorkload,
  hasOtherAway,
  onAgentClick,
  day,
}: {
  agent: DeskAssignmentAgentRow;
  maxWorkload: number | null;
  hasOtherAway: boolean;
  onAgentClick?: (userId: string) => void;
  day: DayWindow;
}): ReactElement => {
  const [isOpen, setIsOpen] = useState(false);
  const timeline = useMemo(
    () => agentDay(agent, day.fromMs, day.toMs, day.endsNow),
    [agent, day.fromMs, day.toMs, day.endsNow],
  );
  const lastAway = agent.awayPeriods[agent.awayPeriods.length - 1];
  const running = lastAway?.ongoing ? lastAway : undefined;
  const isFull = maxWorkload !== null && agent.openInGroup >= maxWorkload;

  return (
    <>
      <tr className='border-b border-desk-border last:border-b-0 dark:border-border'>
        <td className='px-4 py-2.5 text-foreground'>
          {timeline.events.length > 0 ? (
            <button
              type='button'
              onClick={() => setIsOpen(open => !open)}
              aria-expanded={isOpen}
              className='flex items-center gap-1.5 text-left hover:text-desk-accent'
              data-track-category='DeskMetrics'
              data-track-name='ToggleAgentEvents'
            >
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {agent.name ?? 'Unknown'}
            </button>
          ) : (
            <span className='pl-5'>{agent.name ?? 'Unknown'}</span>
          )}
        </td>
        <td className='px-4 py-2.5'>
          <span className='flex items-center gap-1.5 text-xs text-foreground'>
            <span className={cn('size-2 rounded-full', STATE_DOT[agent.state])} />
            {stateLabel(agent)}
          </span>
          {running && (
            <span className='block pl-3.5 text-[11px] text-muted-foreground'>
              {running.startedBeforeRange
                ? `since before ${dateTime(running.from)}`
                : `since ${dateTime(running.from)}`}
            </span>
          )}
        </td>
        <td className='px-4 py-2.5 text-right tabular-nums'>
          {timeline.firstLoginAt !== null
            ? clock(timeline.firstLoginAt)
            : timeline.onlineFromDayStart
              ? 'From start of day'
              : '—'}
        </td>
        <td className='px-4 py-2.5 text-right tabular-nums'>
          {timeline.lastLogoutAt !== null ? clock(timeline.lastLogoutAt) : '—'}
        </td>
        <td className='px-4 py-2.5 text-right tabular-nums'>
          {timeline.onlineMs > 0 ? periodLength(timeline.onlineMs) : '—'}
        </td>
        <td className='px-4 py-2.5 text-right tabular-nums'>{awayTime(agent.breakSeconds)}</td>
        <td className='px-4 py-2.5 text-right tabular-nums'>{awayTime(agent.offlineSeconds)}</td>
        {hasOtherAway && (
          <td className='px-4 py-2.5 text-right tabular-nums'>
            {awayTime(agent.otherAwaySeconds)}
          </td>
        )}
        <td className='px-4 py-2.5 text-right tabular-nums'>
          <TicketCount
            count={agent.openOnDesk}
            onClick={onAgentClick && ((): void => onAgentClick(agent.userId))}
          />
        </td>
        <td
          className={cn(
            'px-4 py-2.5 text-right tabular-nums',
            isFull && 'font-medium text-destructive',
          )}
        >
          {agent.openInGroup}
          {maxWorkload !== null && ` / ${maxWorkload}`}
          {isFull && (agent.openInGroup > maxWorkload ? ' (over)' : ' (full)')}
        </td>
        <td className='px-4 py-2.5 text-right tabular-nums'>
          <TicketCount
            count={agent.assignedInRange}
            onClick={onAgentClick && ((): void => onAgentClick(agent.userId))}
          />
        </td>
      </tr>
      {isOpen && (
        <tr className='border-b border-desk-border bg-muted/20 last:border-b-0 dark:border-border'>
          <td colSpan={hasOtherAway ? 11 : 10} className='px-4 py-2.5 pl-9'>
            <ul className='flex flex-col gap-1 text-xs'>
              {timeline.events.map(event => (
                <li key={`${event.state}-${event.from}`} className='flex flex-wrap gap-x-3'>
                  <span className='w-24 tabular-nums text-muted-foreground'>
                    {event.startedBefore ? 'Start of day' : clock(event.from)}
                  </span>
                  <span className='w-14 font-medium text-foreground'>
                    {TIMELINE_LABEL[event.state]}
                  </span>
                  <span className='tabular-nums text-foreground'>
                    {periodLength(event.to - event.from)}
                    {event.ongoing && ' so far'}
                  </span>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
};

const GroupCard = ({
  group,
  channelId,
  fetchedAt,
  onAgentClick,
  day,
}: {
  group: DeskAssignmentGroup;
  channelId: string;
  fetchedAt: number;
  onAgentClick?: (userId: string) => void;
  day: DayWindow;
}): ReactElement => {
  const navigate = useNavigate();
  const { waiting, agents, maxWorkload } = group;
  const ticketIds = useMemo(() => waiting.items.map(item => item.ticketId), [waiting.items]);
  const [tickets] = useCachedQuery(queries.ticketsByIds({ ticketIds }), {
    enabled: ticketIds.length > 0,
  });
  const ticketById = useMemo(
    () => new Map((tickets ?? []).map(ticket => [ticket.id, ticket])),
    [tickets],
  );
  const hasOtherAway = agents.some(agent => agent.otherAwaySeconds > 0);
  const onlineCount = agents.filter(agent => agent.state === 'ONLINE').length;
  const more = waiting.total - waiting.items.length;

  return (
    <section className={cn(CARD, 'flex flex-col gap-4 p-4')}>
      <div className='flex flex-wrap items-baseline justify-between gap-2'>
        <h3 className='text-sm font-semibold text-foreground'>{group.name}</h3>
        <p className='text-xs text-muted-foreground'>
          {onlineCount} of {agents.length} online
          {maxWorkload !== null && ` · limit ${maxWorkload} open tickets each`}
          {group.overLimitPriority &&
            ` · ${titleCase(group.overLimitPriority)} and above go past the limit`}
        </p>
      </div>

      <div>
        <div className='mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs'>
          <span className='font-medium text-foreground'>Waiting for an agent: {waiting.total}</span>
          {waiting.byPriority.map(({ priority, count }) => (
            <span key={priority} className='flex items-center gap-1 text-muted-foreground'>
              <PriorityGlyph priority={priority as TicketPriority} className='[&>svg]:h-[12px]' />
              {titleCase(priority)} {count}
            </span>
          ))}
          {waiting.oldestQueuedAt !== null && (
            <span className='text-muted-foreground'>
              · oldest waiting {formatWaited(fetchedAt - waiting.oldestQueuedAt)}
            </span>
          )}
        </div>
        {waiting.total === 0 ? (
          <div className='flex items-center gap-2 rounded-[8px] border border-dashed border-desk-border px-3 py-3 text-xs text-muted-foreground dark:border-border'>
            <Inbox size={14} className='text-muted-foreground/60' />
            No tickets waiting
          </div>
        ) : (
          <>
            {onlineCount === 0 && (
              <p className='mb-2 text-xs font-medium text-destructive'>
                No agent is online, so these tickets stay here until someone comes back.
              </p>
            )}
            <div className='overflow-hidden rounded-[8px] border border-desk-border dark:border-border'>
              {waiting.items.map(({ ticketId, priority, queuedAt }, index) => {
                const ticket = ticketById.get(ticketId);
                const href = ticket?.conversationId
                  ? `/chat/dir/${channelId}/${ticket.conversationId}/${ticketId}?selectedTab=details`
                  : null;
                return (
                  <button
                    key={ticketId}
                    type='button'
                    disabled={!href}
                    onClick={() => href && void navigate(href)}
                    className='flex w-full items-center gap-2.5 border-b border-desk-border px-3 py-2 text-left text-xs transition-colors last:border-b-0 enabled:hover:bg-muted/40 dark:border-border'
                    data-track-category='DeskMetrics'
                    data-track-name='OpenQueuedTicket'
                  >
                    <span className='w-5 shrink-0 text-right tabular-nums text-muted-foreground/80'>
                      {index + 1}
                    </span>
                    <PriorityGlyph
                      priority={priority as TicketPriority}
                      className='[&>svg]:h-[12px]'
                    />
                    {ticket?.xyneId && (
                      <span className='shrink-0 font-mono text-[11px] text-muted-foreground'>
                        {ticket.xyneId}
                      </span>
                    )}
                    <span className='min-w-0 flex-1 truncate text-foreground'>
                      {ticket ? ticket.title || 'Untitled ticket' : 'Ticket'}
                    </span>
                    <span className='shrink-0 tabular-nums text-muted-foreground'>
                      waiting {formatWaited(fetchedAt - queuedAt)}
                    </span>
                  </button>
                );
              })}
            </div>
            {more > 0 && (
              <p className='mt-2 text-center text-xs text-muted-foreground'>and {more} more</p>
            )}
          </>
        )}
      </div>

      <div className='overflow-x-auto rounded-[8px] border border-desk-border dark:border-border'>
        <table className='w-full min-w-[1080px] text-sm'>
          <thead>
            <tr className='border-b border-desk-border bg-muted/30 text-left dark:border-border'>
              <th className={HEAD_CELL}>Agent</th>
              <th className={HEAD_CELL}>Now</th>
              <th className={cn(HEAD_CELL, 'text-right')}>First login</th>
              <th className={cn(HEAD_CELL, 'text-right')}>Last logout</th>
              <th className={cn(HEAD_CELL, 'text-right')}>Online</th>
              <th className={cn(HEAD_CELL, 'text-right')}>On break</th>
              <th className={cn(HEAD_CELL, 'text-right')}>Offline</th>
              {hasOtherAway && <th className={cn(HEAD_CELL, 'text-right')}>Paused</th>}
              <th className={cn(HEAD_CELL, 'text-right')}>Open (this desk)</th>
              <th className={cn(HEAD_CELL, 'text-right')}>
                Open (group){maxWorkload !== null && ' / limit'}
              </th>
              <th className={cn(HEAD_CELL, 'text-right')}>Assigned</th>
            </tr>
          </thead>
          <tbody>
            {agents.map(agent => (
              <AgentRows
                key={agent.userId}
                agent={agent}
                maxWorkload={maxWorkload}
                hasOtherAway={hasOtherAway}
                onAgentClick={onAgentClick}
                day={day}
              />
            ))}
            {agents.length === 0 && (
              <tr>
                <td
                  colSpan={hasOtherAway ? 11 : 10}
                  className='px-4 py-6 text-center text-xs text-muted-foreground'
                >
                  This group has no members.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};

/**
 * "Queue" tab of a desk's metrics: per group, the tickets waiting for an agent and each agent's
 * state, open tickets, tickets received and time away on the chosen day.
 */
export const DeskQueueTab = ({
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
  const { data, error, isLoading, isFetching, refetch, dataUpdatedAt } = useDeskAssignmentOverview(
    channelId,
    `${day.getTime()}_${day.getTime() + DAY_MS - 1}`,
    true,
  );
  const isToday = day.getTime() === today.getTime();
  const dayWindow = useMemo<DayWindow>(
    () => ({
      fromMs: data ? new Date(data.range.from).getTime() : day.getTime(),
      toMs: data ? new Date(data.range.to).getTime() : day.getTime(),
      endsNow: isToday,
    }),
    [data, day, isToday],
  );
  const exportCsv = (build: typeof downloadAgentDaySummaryCsv): void => {
    if (data) showDownloadCompleteToast(build({ groups: data.groups, ...dayWindow }));
  };
  const dayLabel =
    day.getTime() === today.getTime()
      ? 'today'
      : `on ${day.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;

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
          Waiting tickets, agent state and open tickets are live. Assigned, break and offline time
          are for tickets and pauses {dayLabel}.
        </p>
      </div>
      <div className='flex flex-wrap items-center gap-2'>
        <button
          type='button'
          onClick={() => exportCsv(downloadAgentDaySummaryCsv)}
          disabled={!data}
          className={CSV_BUTTON}
          data-track-category='DeskMetrics'
          data-track-name='DownloadQueueAgentSummaryCsv'
        >
          <Download className='size-3.5' />
          Day summary CSV
        </button>
        <button
          type='button'
          onClick={() => exportCsv(downloadAgentDayEventsCsv)}
          disabled={!data}
          className={CSV_BUTTON}
          data-track-category='DeskMetrics'
          data-track-name='DownloadQueueAgentEventsCsv'
        >
          <Download className='size-3.5' />
          Events CSV
        </button>
        <button
          type='button'
          onClick={() => void refetch()}
          disabled={isFetching}
          className={cn(
            'flex items-center gap-1.5 rounded-md border border-desk-border px-2 py-1 text-xs font-medium text-muted-foreground transition-colors dark:border-border',
            isFetching ? 'cursor-wait opacity-50' : 'hover:bg-muted hover:text-foreground',
          )}
          data-track-category='DeskMetrics'
          data-track-name='RefreshQueue'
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
          <div className='h-[220px] rounded-[12px] bg-muted/60' />
          <div className='h-[220px] rounded-[12px] bg-muted/60' />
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
            {getApiErrorMessage(error, "Couldn't load the queue.")}
          </p>
          <button
            type='button'
            onClick={() => void refetch()}
            className='rounded-[10px] border border-desk-accent bg-desk-accent px-3 py-1.5 text-sm font-medium text-white shadow-xs hover:opacity-90'
            data-track-category='DeskMetrics'
            data-track-name='RetryQueue'
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!data || data.groups.length === 0) {
    return (
      <div
        className={cn(
          CARD,
          'flex flex-col items-center justify-center gap-2 border-dashed py-16 text-center',
        )}
      >
        <Inbox size={28} className='text-muted-foreground/70' />
        <p className='text-sm font-medium text-foreground'>No user group handles this desk yet</p>
        <p className='max-w-[420px] text-xs text-muted-foreground'>
          Set a default group or routing rules in the desk settings to see its queue and agents
          here.
        </p>
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-4'>
      {toolbar}
      {data.groups.map(group => (
        <GroupCard
          key={group.userGroupId}
          group={group}
          channelId={channelId}
          fetchedAt={dataUpdatedAt}
          onAgentClick={onAgentClick}
          day={dayWindow}
        />
      ))}
    </div>
  );
};
