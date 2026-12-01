import type { MouseEvent, ReactElement } from 'react';
import HoverCard from '../../ui/HoverCard';
import { cn } from '../../../utils/classNames';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';
import { DependencyHoverCardContent } from './DependencyHoverCardContent';
import { relatedTicketIds, useDependencyHighlightStore } from './dependencyHighlightStore';
import { describeBlocking, describePrimary, TONE_CLASS } from './dependencyPresentation';

interface Props {
  ticketId: string;
  boardId?: string | undefined;
  view: TicketDependencyView | undefined;
  snapshot: DependencySnapshot | null;
  /** `compact` for cards and calendar entries, `regular` for the detail view and list rows. */
  size?: 'compact' | 'regular';
  /** The stage name to show when the ticket is paused, e.g. "Waiting on client". */
  pausedLabel?: string | undefined;
  /** Show the quiet "Blocking N" chip beside the state. Off where the strip carries it. */
  showBlocking?: boolean;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
  className?: string;
}

const CHIP = 'inline-flex items-center gap-1 rounded-full border font-medium leading-none';

/**
 * The one dependency indicator used in every view. A ticket shows at most one state badge plus an
 * optional "Blocking N" chip; hovering or focusing it lists the tickets involved, and clicking it
 * traces them in the current view. Renders nothing when there is nothing to say.
 */
export const DependencyBadge = ({
  ticketId,
  boardId,
  view,
  snapshot,
  size = 'regular',
  pausedLabel,
  showBlocking = true,
  onOpenTicket,
  className,
}: Props): ReactElement | null => {
  const traceDependencies = useDependencyHighlightStore(state => state.trace);
  const policy = boardId ? snapshot?.boardsById.get(boardId)?.metadata.dependencyPolicy : undefined;
  const primary = describePrimary(view, { policy, pausedLabel });
  const blocking = showBlocking ? describeBlocking(view) : null;
  if (!view || !snapshot || (!primary && !blocking)) {
    return null;
  }
  const sizing = size === 'compact' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs';
  const icon = size === 'compact' ? 'size-2.5' : 'size-3';
  const trace = (event?: MouseEvent): void => {
    event?.stopPropagation();
    traceDependencies(ticketId, view);
  };

  return (
    <HoverCard
      openDelay={150}
      className='w-80 max-w-[calc(100vw-2rem)]'
      side='bottom'
      align='start'
      trigger={
        <button
          type='button'
          onClick={trace}
          title={[primary?.aria, blocking?.aria].filter(Boolean).join('; ')}
          aria-label={[primary?.aria, blocking?.aria].filter(Boolean).join('; ')}
          className={cn(
            'inline-flex items-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
          data-testid='dependency-badge'
          data-track-category='Dependencies'
          data-track-name='TraceDependencies'
          data-state-name={primary?.state ?? 'blocking'}
        >
          {primary && (
            <span className={cn(CHIP, sizing, TONE_CLASS[primary.tone])}>
              <primary.Icon className={cn(icon, primary.filled && 'fill-current')} aria-hidden />
              {primary.label}
            </span>
          )}
          {blocking && (
            <span className={cn(CHIP, sizing, TONE_CLASS.quiet)}>
              <blocking.Icon className={icon} aria-hidden />
              {size === 'compact' && primary ? blocking.short : blocking.label}
            </span>
          )}
        </button>
      }
    >
      <DependencyHoverCardContent
        view={view}
        snapshot={snapshot}
        onOpenTicket={onOpenTicket}
        {...(relatedTicketIds(ticketId, view).length > 0 ? { onHighlight: () => trace() } : {})}
      />
    </HoverCard>
  );
};
