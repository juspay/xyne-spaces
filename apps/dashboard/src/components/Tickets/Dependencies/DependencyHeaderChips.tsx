import type { ReactElement } from 'react';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';
import { DependencyBadge } from './DependencyBadge';
import { DependencyStrip } from './DependencyStrip';
import { STRIP_STATES } from './dependencyPresentation';

interface Props {
  ticketId: string;
  boardId?: string | undefined;
  view: TicketDependencyView | undefined;
  snapshot: DependencySnapshot | null;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
  /** The slim top bar of the expanded view: a badge only, never the full strip. */
  compact?: boolean;
}

/**
 * What the ticket header says about dependencies. A ticket that needs attention gets the one-line
 * strip; a ticket that only blocks others, or is gated for later, gets a quiet badge. Nothing
 * otherwise, so the header stays short.
 */
export const DependencyHeaderChips = ({
  ticketId,
  boardId,
  view,
  snapshot,
  onOpenTicket,
  compact = false,
}: Props): ReactElement | null => {
  if (!view) return null;
  const needsStrip = !compact && view.primary !== null && STRIP_STATES.has(view.primary);
  return (
    <>
      {needsStrip && (
        <DependencyStrip
          ticketId={ticketId}
          boardId={boardId}
          view={view}
          snapshot={snapshot}
          onOpenTicket={onOpenTicket}
        />
      )}
      <DependencyBadge
        ticketId={ticketId}
        boardId={boardId}
        view={needsStrip ? { ...view, primary: null } : view}
        snapshot={snapshot}
        size={compact ? 'compact' : 'regular'}
        onOpenTicket={onOpenTicket}
      />
    </>
  );
};
