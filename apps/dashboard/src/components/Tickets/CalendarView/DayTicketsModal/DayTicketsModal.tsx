import { MultipleCrossCancelDefault as X } from '@xyne/icons';
import { format } from 'date-fns';
import type { Ticket } from '@xyne/shared';
import { Dialog } from '../../../ui/Dialog';
import { CompactTicketBadge } from '../CompactTicketBadge';
import type { DayTicketsModalProps } from './types';
import { useTicketNoun } from '../../../../contexts/TicketNounContext';
import { Button } from '@/components/ui/Button';

export function DayTicketsModal({
  isOpen,
  onClose,
  date,
  tickets,
  onTicketClick,
}: DayTicketsModalProps) {
  const noun = useTicketNoun();
  const handleTicketClick = (ticket: Ticket) => {
    onTicketClick(ticket);
    onClose();
  };

  return (
    <Dialog
      overlayProps={{
        'data-track-category': 'Tickets',
        'data-track-name': 'CLOSE_DAY_TICKETS_MODAL_BACKDROP',
      }}
      open={isOpen}
      onOpenChange={open => {
        if (!open) onClose();
      }}
      className='max-w-lg max-h-[80vh] overflow-hidden'
      title={format(date, 'EEEE, MMMM d, yyyy')}
      description={`${tickets.length} ticket${tickets.length !== 1 ? 's' : ''} created`}
    >
      <div className='flex max-h-[80vh] flex-col'>
        <div className='flex items-center justify-between px-6 py-5 bg-linear-to-r from-muted to-background border-b border-border'>
          <div>
            <h2 aria-hidden className='text-lg font-semibold text-foreground'>
              {format(date, 'EEEE, MMMM d, yyyy')}
            </h2>
            <p aria-hidden className='text-sm text-muted-foreground mt-0.5'>
              {tickets.length} ticket{tickets.length !== 1 ? 's' : ''} created
            </p>
          </div>
          <Button
            variant='outline'
            size='iconSm'
            type='button'
            onClick={onClose}
            aria-label='Close'
            data-track-category='Tickets'
            data-track-name='CLOSE_DAY_TICKETS_MODAL'
          >
            <X className='w-4 h-4 text-muted-foreground' />
          </Button>
        </div>

        <div className='flex-1 overflow-y-auto p-6 bg-muted/50'>
          {tickets.length > 0 ? (
            <div className='space-y-2'>
              {tickets.map(ticket => (
                <CompactTicketBadge
                  key={ticket.id}
                  ticket={ticket}
                  onClick={() => handleTicketClick(ticket)}
                />
              ))}
            </div>
          ) : (
            <div className='flex flex-col items-center justify-center py-12 text-muted-foreground bg-background rounded-xl border border-dashed border-border'>
              <p className='text-sm'>No {noun.plural} created on this day</p>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
