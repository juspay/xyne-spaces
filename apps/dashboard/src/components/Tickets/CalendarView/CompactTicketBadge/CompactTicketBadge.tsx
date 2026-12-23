import { TextWithPiiChips } from '../../../ui/PiiChip';
import { stripDlpTokens } from '@xyne/shared';
import { getTicketStatusColor } from './utils';
import type { CompactTicketBadgeProps } from './types';

export function CompactTicketBadge({ ticket, onClick }: CompactTicketBadgeProps) {
  const statusColor = getTicketStatusColor(ticket.statusV2);

  return (
    <button
      type='button'
      onClick={onClick}
      className='w-full text-left group'
      title={`${ticket.xyneId}: ${stripDlpTokens(ticket.title ?? '')}`}
      data-track-category='CALENDAR'
      data-track-name='OpenTicketFromCalendar'
      data-track-metadata={JSON.stringify({ ticketId: ticket.id, xyneId: ticket.xyneId })}
    >
      <div className='flex items-center gap-2 p-2 rounded-lg bg-muted hover:bg-background border border-border hover:border-border hover:shadow-xs transition-all duration-200'>
        {/* Status indicator */}
        <div className='w-1.5 h-8 rounded-full shrink-0' style={{ backgroundColor: statusColor }} />

        {/* Content */}
        <div className='flex-1 min-w-0'>
          <div className='flex items-center gap-2 mb-0.5'>
            <span className='text-[10px] font-medium text-muted-foreground font-mono'>
              {ticket.xyneId}
            </span>
          </div>
          <p className='text-xs font-medium text-foreground truncate group-hover:text-foreground'>
            <TextWithPiiChips text={ticket.title} />
          </p>
        </div>
      </div>
    </button>
  );
}
