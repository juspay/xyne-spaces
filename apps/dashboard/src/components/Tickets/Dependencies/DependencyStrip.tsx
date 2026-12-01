import type { ReactElement } from 'react';
import { ChevronRight } from 'lucide-react';
import Popover from '../../ui/Popover';
import { cn } from '../../../utils/classNames';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';
import { DependencyHoverCardContent } from './DependencyHoverCardContent';
import { relatedTicketIds, useDependencyHighlightStore } from './dependencyHighlightStore';
import { describePrimary, stripText, TONE_CLASS } from './dependencyPresentation';

interface Props {
  ticketId: string;
  boardId?: string | undefined;
  view: TicketDependencyView | undefined;
  snapshot: DependencySnapshot | null;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
  className?: string;
}

/**
 * One line in the ticket header, shown only when something needs attention: Blocked, Needs
 * review or At risk. It names the worst state and one key fact; the full list opens from it and
 * editing stays in the Relationships section, so the header never turns into a table.
 */
export const DependencyStrip = ({
  ticketId,
  boardId,
  view,
  snapshot,
  onOpenTicket,
  className,
}: Props): ReactElement | null => {
  const traceDependencies = useDependencyHighlightStore(state => state.trace);
  const text = stripText(ticketId, view, snapshot);
  const policy = boardId ? snapshot?.boardsById.get(boardId)?.metadata.dependencyPolicy : undefined;
  const spec = describePrimary(view, { policy });
  if (!text || !spec || !view || !snapshot) {
    return null;
  }
  return (
    <Popover
      className='w-80 max-w-[calc(100vw-2rem)]'
      side='bottom'
      align='start'
      trigger={
        <button
          type='button'
          data-testid='dependency-strip'
          aria-label={spec.aria}
          className={cn(
            'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
            TONE_CLASS[spec.tone],
            className,
          )}
        >
          <spec.Icon
            className={cn('size-3.5 shrink-0', spec.filled && 'fill-current')}
            aria-hidden
          />
          <span className='truncate'>{text}</span>
          <ChevronRight className='size-3 shrink-0' aria-hidden />
        </button>
      }
    >
      <DependencyHoverCardContent
        view={view}
        snapshot={snapshot}
        onOpenTicket={onOpenTicket}
        {...(relatedTicketIds(ticketId, view).length > 0
          ? { onHighlight: () => traceDependencies(ticketId, view) }
          : {})}
      />
    </Popover>
  );
};
