import { useMemo, type ReactElement } from 'react';
import { Lock } from 'lucide-react';
import { lockedStageIds } from '@xyne/shared';
import { Tooltip } from '../../ui/Tooltip';
import { useSharedDependencyView } from './DependencyStateContext';
import { useDependencyDragStore } from './dependencyDragStore';

/**
 * Whether the ticket being dragged is barred from a stage by an unfinished dependency. Computed
 * from the rules the server enforces, so the lock never promises a move the server would allow.
 * The stage the ticket is already in is never marked: it is not a move.
 */
export function useStageLockedForDrag(stageId: string): boolean {
  const draggingId = useDependencyDragStore(state => state.draggingId);
  const { snapshot, view } = useSharedDependencyView(draggingId ?? '');
  return useMemo(() => {
    if (!draggingId || !snapshot || !view || view.blockedBy.length === 0) return false;
    const ticket = snapshot.ticketsById.get(draggingId);
    const board = ticket && snapshot.boardsById.get(ticket.boardId);
    const stage = snapshot.stagesById.get(stageId);
    if (!ticket || !board || !stage || stage.name === ticket.stageName) return false;
    const stages = [...snapshot.stagesById.values()].filter(s => s.boardId === board.id);
    return view.blockedBy.some(edge =>
      lockedStageIds(board, stages, edge.gatedStageId).includes(stageId),
    );
  }, [draggingId, snapshot, view, stageId]);
}

/** A lock beside a column title while a gated ticket is being dragged. */
export const StageLockMark = ({ stageId }: { stageId: string }): ReactElement | null => {
  const locked = useStageLockedForDrag(stageId);
  if (!locked) return null;
  return (
    <Tooltip content='Locked for this ticket until its dependencies are done'>
      <Lock className='size-3 shrink-0 text-destructive' aria-label='Locked by a dependency' />
    </Tooltip>
  );
};
