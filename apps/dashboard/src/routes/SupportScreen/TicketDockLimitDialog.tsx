import type { ReactElement } from 'react';
import Dialog from '../../components/ui/Dialog';
import { Button } from '../../components/ui/Button/Button';
import { TICKET_DOCK_LIMIT, type DockedTicket, type DockedTicketRef } from './useTicketDock';

interface TicketDockLimitDialogProps {
  /** The ticket waiting for room. */
  pending: DockedTicketRef;
  tickets: readonly DockedTicket[];
  onReplace: (closeId: string) => void;
  onCancel: () => void;
}

/**
 * Asked when a ticket is opened with the dock full: which docked ticket should make
 * room for it. Mounted only while a ticket is waiting.
 */
export const TicketDockLimitDialog = ({
  pending,
  tickets,
  onReplace,
  onCancel,
}: TicketDockLimitDialogProps): ReactElement => (
  <Dialog
    open
    onOpenChange={open => {
      if (!open) {
        onCancel();
      }
    }}
    title='The ticket dock is full'
    description='Close a docked ticket to open another.'
    testId='ticket-dock-limit-dialog'
  >
    <div className='p-6'>
      <h3 className='text-lg font-semibold'>{TICKET_DOCK_LIMIT} tickets are already open</h3>
      <p className='mt-1 text-sm text-muted-foreground'>
        Close one to open <span className='font-mono text-foreground'>{pending.xyneId}</span>.
      </p>
      <ul className='mt-4 flex flex-col gap-1.5'>
        {tickets.map(ticket => (
          <li
            key={ticket.id}
            className='flex items-center gap-2 rounded-lg border border-border py-1.5 pl-3 pr-1.5'
          >
            <span className='shrink-0 font-mono text-xs text-muted-foreground'>
              {ticket.xyneId}
            </span>
            <span className='min-w-0 flex-1 truncate text-sm'>{ticket.title}</span>
            <Button
              variant='secondary'
              size='sm'
              onClick={() => onReplace(ticket.id)}
              aria-label={`Close ${ticket.xyneId}`}
              data-track-category='Support'
              data-track-name='ReplaceDockedTicket'
            >
              Close
            </Button>
          </li>
        ))}
      </ul>
      <div className='mt-5 flex justify-end'>
        <Button
          variant='secondary'
          onClick={onCancel}
          data-track-category='Support'
          data-track-name='CancelDockedTicketReplace'
        >
          Cancel
        </Button>
      </div>
    </div>
  </Dialog>
);
