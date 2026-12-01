import { getTicketStatusColor } from './utils';
import type { CompactTicketBadgeProps } from './types';
import { DependencyBadge } from '../../Dependencies/DependencyBadge';
import { useSharedDependencyView } from '../../Dependencies/DependencyStateContext';
import { describePrimary, EDGE_CLASS } from '../../Dependencies/dependencyPresentation';
import { HIGHLIGHT_CLASS, useHighlightRole } from '../../Dependencies/dependencyHighlightStore';
import { useCalendarDateMode } from '../dateMode';
import { cn } from '../../../../utils/classNames';

export function CompactTicketBadge({ ticket, onClick }: CompactTicketBadgeProps) {
  const statusColor = getTicketStatusColor(ticket.statusV2);
  const { view, snapshot } = useSharedDependencyView(ticket.id);
  const highlightRole = useHighlightRole(ticket.id);
  const dateMode = useCalendarDateMode();
  const edge = describePrimary(view)?.edge ?? null;

  // On the due-date calendar, outline a ticket scheduled before a blocker that is due after it:
  // the one conflict a plain list of dates would hide.
  const ticketDue = ticket.eta ? Number(ticket.eta) : null;
  const conflicts =
    dateMode === 'eta' &&
    ticketDue !== null &&
    (view?.blockedBy ?? []).some(dependency => {
      const blocker = snapshot?.ticketsById.get(dependency.blockerTicketId);
      const blockerDue = blocker?.eta ? new Date(blocker.eta).getTime() : null;
      return blockerDue !== null && blockerDue > ticketDue;
    });

  return (
    <div className='group relative'>
      <button
        type='button'
        onClick={onClick}
        className='w-full text-left'
        title={`${ticket.xyneId}: ${ticket.title}`}
        data-track-category='CALENDAR'
        data-track-name='OpenTicketFromCalendar'
        data-track-metadata={JSON.stringify({ ticketId: ticket.id, xyneId: ticket.xyneId })}
        data-dependency-conflict={conflicts || undefined}
        data-dependency-ticket={ticket.id}
      >
        <div
          className={cn(
            'flex items-center gap-2 p-2 rounded-lg bg-muted hover:bg-background border border-border hover:border-border hover:shadow-sm transition-all duration-200',
            edge && EDGE_CLASS[edge],
            conflicts && 'ring-2 ring-destructive',
            highlightRole && HIGHLIGHT_CLASS[highlightRole],
          )}
        >
          {/* Status indicator */}
          <div
            className='w-1.5 h-8 rounded-full flex-shrink-0'
            style={{ backgroundColor: statusColor }}
          />

          {/* Content */}
          <div className='flex-1 min-w-0'>
            <div className='flex items-center gap-2 mb-0.5'>
              <span className='text-[10px] font-medium text-muted-foreground font-mono'>
                {ticket.xyneId}
              </span>
            </div>
            <p className='text-xs font-medium text-foreground truncate group-hover:text-foreground'>
              {ticket.title}
            </p>
          </div>
        </div>
      </button>
      {/* Beside the button, not inside it: a button cannot contain a button. */}
      <div className='absolute right-2 top-1/2 -translate-y-1/2'>
        <DependencyBadge
          ticketId={ticket.id}
          boardId={ticket.boardId || undefined}
          view={view}
          snapshot={snapshot}
          size='compact'
        />
      </div>
    </div>
  );
}
