import { ReactElement, ReactNode } from 'react';
import {
  ChevronUp,
  DoubleChevronUp as ChevronsDownUp,
  MaximizeTwoArrow,
  MultipleCrossCancelDefault as X,
} from '@xyne/icons';
import { cn } from '../../utils/classNames';
import { COMPOSE_WINDOW_WIDTH_PX } from '../../components/xyne-desk/EmailComposer/ComposeEmailModal';
import type { DockedTicket } from './useTicketDock';

interface TicketDockWindowProps {
  ticket: DockedTicket;
  /** The window being worked in: drawn with an accent edge, since it is where keys go. */
  active: boolean;
  onActivate: (id: string) => void;
  onMinimizedChange: (id: string, minimized: boolean) => void;
  onClose: (id: string) => void;
  onOpenFullPage: (ticket: DockedTicket) => void;
  children: ReactNode;
}

/**
 * One docked ticket's window. Same chrome as the compose windows it shares the
 * bottom strip with: width, corners, shadow, and minimizing to a bar.
 *
 * Minimizing hides the ticket rather than unmounting it, so a half-written reply
 * and the scroll position are still there when it comes back up.
 */
export const TicketDockWindow = ({
  ticket,
  active,
  onActivate,
  onMinimizedChange,
  onClose,
  onOpenFullPage,
  children,
}: TicketDockWindowProps): ReactElement => {
  const { minimized } = ticket;
  const expand = (): void => onMinimizedChange(ticket.id, false);

  return (
    <div
      className={cn(
        'shrink-0 pointer-events-auto bg-background border rounded-t-2xl shadow-xl flex flex-col self-end overflow-hidden transition-[width] duration-200',
        active ? 'border-primary/60' : 'border-border',
      )}
      style={{
        width: minimized ? '260px' : `${COMPOSE_WINDOW_WIDTH_PX}px`,
        ...(minimized ? {} : { height: 'min(75vh, 760px)' }),
      }}
      role='dialog'
      aria-label={`Ticket ${ticket.xyneId}`}
      // Capture, so a click anywhere in the window (or in a menu it opened, which
      // React routes through here even from a portal) makes it the one the keyboard
      // talks to. The page's own capture handler runs first and hands the keys
      // back to the page; this one runs after it and wins.
      onPointerDownCapture={() => onActivate(ticket.id)}
      onFocusCapture={() => onActivate(ticket.id)}
    >
      <div
        className={cn(
          'flex items-center gap-2 px-4 py-2.5 shrink-0',
          minimized ? 'cursor-pointer' : 'border-b border-border',
        )}
        onClick={minimized ? expand : undefined}
        role={minimized ? 'button' : undefined}
        tabIndex={minimized ? 0 : undefined}
        onKeyDown={e => {
          if (!minimized) {
            return;
          }
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            expand();
          }
        }}
        data-track-category='Support'
        data-track-name='ExpandDockedTicketFromHeader'
      >
        <span className='font-mono text-xs text-muted-foreground shrink-0'>{ticket.xyneId}</span>
        <span className='text-sm font-medium truncate flex-1 min-w-0'>{ticket.title}</span>
        <div className='flex items-center gap-1 shrink-0'>
          {!minimized && (
            <button
              type='button'
              onClick={e => {
                e.stopPropagation();
                onOpenFullPage(ticket);
              }}
              className='p-1 hover:bg-accent rounded'
              aria-label='Open full page'
              title='Open full page'
              data-track-category='Support'
              data-track-name='OpenDockedTicketFullPage'
            >
              <MaximizeTwoArrow size={14} />
            </button>
          )}
          <button
            type='button'
            onClick={e => {
              e.stopPropagation();
              onMinimizedChange(ticket.id, !minimized);
            }}
            className='p-1 hover:bg-accent rounded'
            aria-label={minimized ? 'Expand ticket' : 'Minimize ticket'}
            title={minimized ? 'Expand' : 'Minimize'}
            data-track-category='Support'
            data-track-name='ToggleDockedTicketMinimize'
          >
            {minimized ? <ChevronUp size={14} /> : <ChevronsDownUp size={14} />}
          </button>
          <button
            type='button'
            onClick={e => {
              e.stopPropagation();
              onClose(ticket.id);
            }}
            className='p-1 hover:bg-accent rounded'
            aria-label='Close ticket'
            title='Close'
            data-track-category='Support'
            data-track-name='CloseDockedTicket'
          >
            <X size={14} />
          </button>
        </div>
      </div>
      <div className={cn('flex-1 min-h-0', minimized && 'hidden')}>{children}</div>
    </div>
  );
};
