import { ReactElement, ReactNode } from 'react';
import {
  ArrowRightUp,
  ChevronUp,
  Hashtag,
  LockClose,
  MinusDefault,
  MultipleCrossCancelDefault as X,
  TicketToken,
} from '@xyne/icons';
import { Tooltip } from '../../components/ui/Tooltip/Tooltip';
import { STREAM_PRESS } from '../../components/Streams/components/Streams/Streams.types';
import { cn } from '../../utils/classNames';
import type { DockedTicket } from './useTicketDock';

/** The CSS variable the dock strip sets to the width an open card should take. */
export const DOCK_CARD_WIDTH_VAR = '--dock-card-width';

const MINIMIZED_WIDTH_PX = 260;

interface TicketDockWindowProps {
  ticket: DockedTicket;
  /** The card being worked in, and so the one whose controls stay showing. */
  active: boolean;
  onActivate: (id: string) => void;
  onMinimizedChange: (id: string, minimized: boolean) => void;
  onClose: (id: string) => void;
  onOpenFullPage: (ticket: DockedTicket) => void;
  /** The desk the ticket belongs to: docked tickets can come from different desks. */
  deskName?: string | undefined;
  isDeskPrivate?: boolean;
  children: ReactNode;
}

/**
 * One docked ticket, as a card in the dock's row. It is drawn the way a Streams
 * column is at rest: a border and no shadow, a 20px radius, a 40px header with
 * the ticket's icon and id, and controls that show on the card being worked in
 * and on hover. Close turns red on hover, as it does in Streams.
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
  deskName,
  isDeskPrivate = false,
  children,
}: TicketDockWindowProps): ReactElement => {
  const { minimized } = ticket;
  const expand = (): void => onMinimizedChange(ticket.id, false);
  const control = cn(
    STREAM_PRESS,
    'shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:opacity-100',
    active ? 'opacity-100' : 'opacity-0 group-hover/card:opacity-100',
  );

  return (
    <div
      // Flush with the bottom of the page, like the compose windows beside it, so
      // nothing of the list shows underneath a card. It does not clip, so the gap
      // fill can sit outside it; the wrapper inside clips the ticket instead.
      className='group/card pointer-events-auto relative flex max-w-full shrink-0 flex-col rounded-t-[20px] border border-b-0 border-border bg-background'
      style={{
        width: minimized ? `${MINIMIZED_WIDTH_PX}px` : `var(${DOCK_CARD_WIDTH_VAR}, 560px)`,
        ...(minimized ? {} : { height: 'min(75vh, 760px)' }),
      }}
      role='group'
      aria-label={`Ticket ${ticket.xyneId}`}
      data-dock-ticket={ticket.id}
      data-dock-minimized={minimized || undefined}
      // Capture, so a click anywhere in the card (or in a menu it opened, which
      // React routes through here even from a portal) makes it the one the keyboard
      // talks to. The page's own capture handler runs first and hands the keys
      // back to the page; this one runs after it and wins.
      onPointerDownCapture={() => onActivate(ticket.id)}
      onFocusCapture={() => onActivate(ticket.id)}
    >
      {/* The 8px gap to the card before, in the page's colour, so the list's text
          never shows through a sliver of it. It starts where the 20px corners end,
          19px down inside the border: drawn any higher, it shows between the
          corners as a white tab behind the card. Beside a minimized card it is
          only as tall as that card's straight edge, 21px of its 41px. */}
      <span
        aria-hidden
        className='absolute bottom-0 right-[calc(100%_+_1px)] h-[calc(100%_-_19px)] w-2 bg-background group-first/card:hidden [[data-dock-minimized]+*>&]:h-[21px]'
      />
      <div className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[19px]'>
        <div
          className={cn(
            'flex h-10 shrink-0 items-center gap-2 px-3',
            minimized && 'cursor-pointer',
          )}
          data-dock-card-header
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
          <TicketToken className='size-3.5 shrink-0 text-foreground' aria-hidden />
          {/* The id and its desk while open: the ticket's own header right below
            carries the subject, and the desk tells apart tickets docked from different
            desks. A minimized card has no header below it, so it shows the subject. */}
          <span className='shrink-0 text-base font-medium tracking-[-0.32px]'>{ticket.xyneId}</span>
          {minimized ? (
            <span className='min-w-0 flex-1 truncate text-sm text-muted-foreground'>
              {ticket.title}
            </span>
          ) : (
            <>
              {deskName && (
                <span
                  className='flex min-w-0 items-center gap-1 text-sm text-muted-foreground'
                  title={deskName}
                >
                  {isDeskPrivate ? (
                    <LockClose size={12} className='shrink-0' aria-label='Private desk' />
                  ) : (
                    <Hashtag size={12} className='shrink-0' aria-hidden />
                  )}
                  <span className='truncate'>{deskName}</span>
                </span>
              )}
              <Tooltip
                content='Open full page'
                side='bottom'
                className='pointer-events-none'
                sideOffset={6}
              >
                <button
                  type='button'
                  onClick={e => {
                    e.stopPropagation();
                    onOpenFullPage(ticket);
                  }}
                  aria-label='Open full page'
                  className={control}
                  data-track-category='Support'
                  data-track-name='OpenDockedTicketFullPage'
                >
                  <ArrowRightUp className='size-3.5' />
                </button>
              </Tooltip>
            </>
          )}
          <div className='ml-auto flex shrink-0 items-center gap-1'>
            <Tooltip
              content={minimized ? 'Expand' : 'Minimize'}
              side='bottom'
              className='pointer-events-none'
              sideOffset={6}
            >
              <button
                type='button'
                onClick={e => {
                  e.stopPropagation();
                  onMinimizedChange(ticket.id, !minimized);
                }}
                aria-label={minimized ? 'Expand ticket' : 'Minimize ticket'}
                className={control}
                data-track-category='Support'
                data-track-name='ToggleDockedTicketMinimize'
              >
                {minimized ? (
                  <ChevronUp className='size-3.5' />
                ) : (
                  <MinusDefault className='size-3.5' />
                )}
              </button>
            </Tooltip>
            <Tooltip content='Close' side='bottom' className='pointer-events-none' sideOffset={6}>
              <button
                type='button'
                onClick={e => {
                  e.stopPropagation();
                  onClose(ticket.id);
                }}
                aria-label='Close ticket'
                className={cn(control, 'hover:bg-destructive/10 hover:text-destructive')}
                data-track-category='Support'
                data-track-name='CloseDockedTicket'
              >
                <X className='size-3.5' />
              </button>
            </Tooltip>
          </div>
        </div>
        <div className={cn('min-h-0 flex-1', minimized && 'hidden')}>{children}</div>
      </div>
    </div>
  );
};
