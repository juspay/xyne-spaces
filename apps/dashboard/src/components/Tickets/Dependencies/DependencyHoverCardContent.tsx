import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Lock } from 'lucide-react';
import Button from '../../ui/Button';
import type { DependencyEdgeView } from '../../../services/clients/dependenciesApi';
import { dependencyErrorMessage, nudgeBlocker } from '../../../services/clients/dependenciesApi';
import type { DependencySnapshot, TicketDependencyView } from '../../../hooks/useDependencyState';
import { formatShortDate, isRestrictedId, RESTRICTED_LABEL } from './dependencyPresentation';

interface Props {
  view: TicketDependencyView;
  snapshot: DependencySnapshot;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
  onHighlight?: (() => void) | undefined;
}

function stageIsPaused(snapshot: DependencySnapshot, boardId: string, stageName: string): boolean {
  for (const stage of snapshot.stagesById.values()) {
    if (stage.boardId === boardId && stage.name === stageName) {
      return stage.defaultTicketStatusV2 === 'PAUSED';
    }
  }
  return false;
}

const Row = ({
  edge,
  otherId,
  waitingOnIt,
  snapshot,
  onOpenTicket,
}: {
  edge: DependencyEdgeView;
  otherId: string;
  /** True for a blocker this ticket waits on; false for a dependent waiting on this ticket. */
  waitingOnIt: boolean;
  snapshot: DependencySnapshot;
  onOpenTicket?: ((ticketId: string) => void) | undefined;
}): ReactElement => {
  const [nudging, setNudging] = useState(false);
  const other = isRestrictedId(otherId) ? null : snapshot.ticketsById.get(otherId);
  if (!other) {
    return (
      <li className='flex items-center gap-2 text-xs text-muted-foreground'>
        <Lock className='size-3' aria-hidden />
        {RESTRICTED_LABEL}
      </li>
    );
  }
  const stageId = waitingOnIt ? edge.satisfiedStageId : edge.gatedStageId;
  const stageName = stageId ? snapshot.stagesById.get(stageId)?.name : null;
  const eta = formatShortDate(other.eta);
  const paused = stageIsPaused(snapshot, other.boardId, other.stageName);
  const nudge = async (): Promise<void> => {
    setNudging(true);
    try {
      await nudgeBlocker(edge.id);
      toast.success('Asked the owner for an update');
    } catch (error) {
      toast.error(dependencyErrorMessage(error, 'Could not send the nudge'));
    } finally {
      setNudging(false);
    }
  };
  return (
    <li className='flex items-start justify-between gap-2'>
      <div className='min-w-0'>
        <p className='truncate text-xs font-medium text-foreground'>
          {other.xyneId ? `${other.xyneId} · ` : ''}
          {other.title}
        </p>
        <p className='text-[11px] text-muted-foreground'>
          {other.stageName}
          {paused ? ' (paused)' : ''}
          {waitingOnIt
            ? ` · needs ${stageName ?? 'Completed'}`
            : ` · gates ${stageName ?? 'its final stage'}`}
          {eta ? ` · ETA ${eta}` : ''}
        </p>
      </div>
      <div className='flex shrink-0 gap-1'>
        {waitingOnIt && edge.kind === 'BLOCKS' && (
          <Button
            variant='ghost'
            size='inline'
            className='px-1.5 py-0.5 text-[11px]'
            loading={nudging}
            onClick={() => void nudge()}
          >
            Nudge
          </Button>
        )}
        {onOpenTicket && (
          <Button
            variant='ghost'
            size='inline'
            className='px-1.5 py-0.5 text-[11px]'
            onClick={() => onOpenTicket(other.id)}
          >
            Open
          </Button>
        )}
      </div>
    </li>
  );
};

/** The list behind every badge and the header strip: who this ticket waits on, and who waits on it. */
export const DependencyHoverCardContent = ({
  view,
  snapshot,
  onOpenTicket,
  onHighlight,
}: Props): ReactElement => (
  <div className='flex w-full min-w-0 flex-col gap-3' data-testid='dependency-hover-card'>
    {view.blockedBy.length === 0 && view.blocking.length === 0 && (
      <p className='text-xs text-muted-foreground' data-testid='dependency-hover-card-clear'>
        {view.primary === 'Unblocked'
          ? 'Everything this ticket was waiting on is done.'
          : 'No open dependencies.'}
      </p>
    )}
    {view.blockedBy.length > 0 && (
      <section aria-label='Waiting on'>
        <h4 className='mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground'>
          Waiting on
        </h4>
        <ul className='flex flex-col gap-1.5'>
          {view.blockedBy.map(edge => (
            <Row
              key={edge.id}
              edge={edge}
              otherId={edge.blockerTicketId}
              waitingOnIt
              snapshot={snapshot}
              onOpenTicket={onOpenTicket}
            />
          ))}
        </ul>
      </section>
    )}
    {view.blocking.length > 0 && (
      <section aria-label='Waiting on this'>
        <h4 className='mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground'>
          Waiting on this
        </h4>
        <ul className='flex flex-col gap-1.5'>
          {view.blocking.map(edge => (
            <Row
              key={edge.id}
              edge={edge}
              otherId={edge.dependentTicketId}
              waitingOnIt={false}
              snapshot={snapshot}
              onOpenTicket={onOpenTicket}
            />
          ))}
        </ul>
      </section>
    )}
    {(view.chain.upstream > view.blockedBy.length ||
      view.chain.downstream > view.blocking.length) && (
      <p className='text-[11px] text-muted-foreground' data-testid='dependency-chain-summary'>
        Part of a longer chain: {view.chain.upstream} upstream, {view.chain.downstream} downstream
        in total.
      </p>
    )}
    {onHighlight && (
      <Button variant='outline' size='sm' className='w-full min-w-0' onClick={onHighlight}>
        Highlight related tickets
      </Button>
    )}
  </div>
);
