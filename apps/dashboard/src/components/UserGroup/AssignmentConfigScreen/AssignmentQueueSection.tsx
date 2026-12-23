import { stripDlpTokens } from '@xyne/shared';
import { ReactElement, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { Inbox, RefreshCw } from 'lucide-react';
import { useAssignmentQueue } from '../../../hooks/useAssignmentQueue';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { cn } from '../../../utils/classNames';
import { formatWaited } from '../../../utils/dateUtils';
import { PriorityGlyph } from '../../Tickets/TicketDetails/TicketHeader';

export const AssignmentQueueSection = ({
  userGroupId,
}: {
  userGroupId: string;
}): ReactElement | null => {
  const navigate = useNavigate();
  const { data, error, isLoading, isFetching, refetch, dataUpdatedAt } =
    useAssignmentQueue(userGroupId);

  const ticketIds = useMemo(() => (data?.items ?? []).map(item => item.ticketId), [data]);
  const [tickets, ticketsDetails] = useCachedQuery(queries.ticketsByIds({ ticketIds }), {
    enabled: ticketIds.length > 0,
  });

  const rows = useMemo(() => {
    const byId = new Map((tickets ?? []).map(ticket => [ticket.id, ticket]));
    return (data?.items ?? []).flatMap(item => {
      const ticket = byId.get(item.ticketId);
      if (ticket && (ticket.assignedTo || ticket.isArchived || ticket.userGroupId !== userGroupId))
        return [];
      return [{ ...item, ticket }];
    });
  }, [data, tickets, userGroupId]);

  if (isAxiosError(error) && error.response?.status === 403) return null;

  const more = data ? data.total - data.items.length : 0;
  const total = data ? data.total - (data.items.length - rows.length) : 0;

  return (
    <div className='rounded-2xl border border-border bg-card p-4'>
      <div className='mb-3 flex items-start justify-between gap-2'>
        <div>
          <h2 className='text-sm font-semibold text-foreground'>
            Waiting for an agent{total > 0 ? ` (${total})` : ''}
          </h2>
          <p className='mt-1 text-[13px] leading-[1.4] text-muted-foreground'>
            Tickets that will be assigned as soon as someone has room, highest priority first, then
            oldest.
          </p>
        </div>
        <button
          type='button'
          onClick={() => void refetch()}
          disabled={isFetching}
          className={cn(
            'mt-0.5 flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs font-medium text-muted-foreground transition-colors',
            isFetching ? 'cursor-wait opacity-50' : 'hover:bg-muted hover:text-foreground',
          )}
          data-track-category='AssignmentQueue'
          data-track-name='RefreshAssignmentQueue'
        >
          <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
          Refresh
        </button>
      </div>

      {error && !data ? (
        <div className='border-t border-border py-8 text-center text-[13px] text-muted-foreground'>
          Couldn&apos;t load the queue.
        </div>
      ) : isLoading ? (
        <div className='flex items-center justify-center gap-2 border-t border-border py-8 text-[13px] text-muted-foreground'>
          <RefreshCw className='size-4 animate-spin text-muted-foreground/60' />
          Loading queue…
        </div>
      ) : total === 0 ? (
        <div className='flex flex-col items-center gap-2 border-t border-border py-8'>
          <Inbox className='size-5 text-muted-foreground/50' />
          <p className='text-[13px] text-muted-foreground'>No tickets waiting</p>
        </div>
      ) : (
        <>
          <div
            className={cn(
              'overflow-hidden rounded-lg border border-border animate-fade-in',
              rows.length === 0 && 'hidden',
            )}
          >
            {rows.map(({ ticketId, queuedAt, ticket }, index) => {
              const href =
                ticket?.channelId && ticket.conversationId
                  ? `/chat/dir/${ticket.channelId}/${ticket.conversationId}/${ticket.id}?selectedTab=details`
                  : null;
              return (
                <button
                  key={ticketId}
                  type='button'
                  disabled={!href}
                  onClick={() => href && void navigate(href)}
                  className='flex w-full items-center gap-2.5 border-b border-border px-3 py-2.5 text-left text-xs transition-colors last:border-b-0 enabled:hover:bg-muted/40'
                  data-track-category='AssignmentQueue'
                  data-track-name='OpenQueuedTicket'
                >
                  <span className='w-5 shrink-0 text-right tabular-nums text-muted-foreground/80'>
                    {index + 1}
                  </span>
                  {ticket?.priority && (
                    <PriorityGlyph priority={ticket.priority} className='[&>svg]:h-[12px]' />
                  )}
                  {ticket?.xyneId && (
                    <span className='shrink-0 font-mono text-[11px] text-muted-foreground'>
                      {ticket.xyneId}
                    </span>
                  )}
                  <span className='min-w-0 flex-1 truncate text-foreground'>
                    {ticket
                      ? stripDlpTokens(ticket.title ?? '') || 'Untitled ticket'
                      : ticketsDetails.type === 'complete'
                        ? "Ticket you don't have access to"
                        : 'Loading…'}
                  </span>
                  <span className='shrink-0 tabular-nums text-muted-foreground'>
                    waiting {formatWaited(dataUpdatedAt - queuedAt)}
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
  );
};
