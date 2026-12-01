import {
  createBlocksOp, deleteBlocksOp, markSatisfiedOp, nudgeBlockerOp, updateBlocksOp,
  updateSubTicketGatingOp, type DependencyActor,
} from '@/bypassAcl/transactions/dependencyService';
import { ActivityClassification } from '@xyne/shared';
import { activityService } from '@/services/activity/activityService';
import { logger } from '@/utils/logger';
import { DEPENDENCY_ACTIVITY_ACTION, onTicketStageEntered } from './effects';
import { previewDependencyGate } from '@/bypassAcl/transactions/dependencyGate';
import { listOpenChildren } from '@/bypassAcl/transactions/dependencyQueries';
import { repositories } from '@/database/repositories';
import { ticketStageTransitionService } from '@/services/stageTransition/ticketStageTransitionService';
import { DependencyGateError, type CreateBlocksInput, type DependencySettings } from './types';
export { readDependencies } from '@/bypassAcl/transactions/dependencyRead';

export async function createBlocks(actor: DependencyActor, input: CreateBlocksInput): Promise<{ id: string }> {
  const created = await createBlocksOp(actor, input);
  // Tell the blocker's owner who is now waiting on them. Best-effort and after commit.
  if (created.blockerAssignee && created.blockerAssignee !== actor.userId) {
    await activityService
      .createActivity({
        userId: created.blockerAssignee,
        actorAction: DEPENDENCY_ACTIVITY_ACTION.blocking,
        actionSource: 'ticket',
        actionSourceId: created.blockerTicketId,
        ticketId: created.blockerTicketId,
        actorId: actor.userId,
        classification: ActivityClassification.FYI,
      })
      .catch((error: unknown) => {
        logger.error('[Dependencies] Failed to notify the blocker owner', { error });
      });
  }
  return { id: created.id };
}
export const updateBlocks = (actor: DependencyActor, id: string, input: DependencySettings) =>
  updateBlocksOp(actor, id, input);
export const deleteBlocks = (actor: DependencyActor, id: string) =>
  deleteBlocksOp(actor, id);
export const markSatisfied = (actor: DependencyActor, id: string) =>
  markSatisfiedOp(actor, id);
export const updateSubTicketGating = (actor: DependencyActor, id: string, input: DependencySettings) =>
  updateSubTicketGatingOp(actor, id, input);

export { listTicketIdsByDependencyFilter, type DependencyFilterKind } from '@/bypassAcl/transactions/dependencyQueries';

export function previewMove(
  actor: DependencyActor,
  input: { ticketId: string; stageName?: string | undefined; statusV2?: string | undefined },
) {
  return previewDependencyGate({
    ticketId: input.ticketId,
    stageName: input.stageName,
    statusV2: input.statusV2,
    userId: actor.userId,
    workspaceId: actor.workspaceId,
  });
}

export async function nudgeBlocker(actor: DependencyActor, edgeId: string): Promise<{ ok: true }> {
  const nudged = await nudgeBlockerOp(actor, edgeId);
  if (nudged.blockerAssignee && nudged.blockerAssignee !== actor.userId) {
    await activityService
      .createActivity({
        userId: nudged.blockerAssignee,
        actorAction: DEPENDENCY_ACTIVITY_ACTION.nudge,
        actionSource: 'ticket',
        actionSourceId: nudged.blockerTicketId,
        ticketId: nudged.blockerTicketId,
        channelId: nudged.channelId,
        actorId: actor.userId,
        classification: ActivityClassification.FYI,
      })
      .catch((error: unknown) => {
        logger.error('[Dependencies] Failed to notify the blocker owner of a nudge', { error });
      });
  }
  return { ok: true };
}

export type CancelSkipReason = 'NO_PERMISSION' | 'NO_CANCEL_STAGE' | 'GATED' | 'NEEDS_APPROVAL' | 'FAILED';

export interface CancelOpenResult {
  cancelled: number;
  skipped: Array<{ ticketId: string; xyneId: string | null; reason: CancelSkipReason }>;
  /** Open sub-tickets the viewer cannot read; they are left untouched. */
  restrictedCount: number;
}

/**
 * Cancels the parent's open sub-tickets one by one, each through the normal gated stage move, so
 * a child that cannot be cancelled (no permission, no cancelled stage, a gate, an approval) is
 * reported and skipped instead of failing the rest.
 */
export async function cancelOpenSubTickets(actor: DependencyActor, parentTicketId: string): Promise<CancelOpenResult> {
  const { children, restrictedCount } = await listOpenChildren(actor, parentTicketId);
  const result: CancelOpenResult = { cancelled: 0, skipped: [], restrictedCount };
  const cancelledIds: string[] = [];
  for (const child of children) {
    const skip = (reason: CancelSkipReason) =>
      result.skipped.push({ ticketId: child.ticketId, xyneId: child.xyneId, reason });
    if (!child.editable) {
      skip('NO_PERMISSION');
      continue;
    }
    if (!child.cancelStageName || child.boardType === 'FLOW') {
      skip('NO_CANCEL_STAGE');
      continue;
    }
    try {
      if (child.boardType === 'NON_LINEAR') {
        const moved = await ticketStageTransitionService.transitionTicket(
          child.ticketId, actor.userId, child.cancelStageName,
        );
        if (moved.success) {
          result.cancelled += 1;
          cancelledIds.push(child.ticketId);
        } else {
          skip(moved.dependencyGate ? 'GATED' : moved.requiresApproval ? 'NEEDS_APPROVAL' : 'FAILED');
        }
      } else {
        await repositories.tickets.updateTicketStage(child.ticketId, child.cancelStageName, actor.userId);
        result.cancelled += 1;
        cancelledIds.push(child.ticketId);
      }
    } catch (error) {
      if (error instanceof DependencyGateError) {
        skip('GATED');
      } else {
        logger.error('[Dependencies] Failed to cancel an open sub-ticket', { ticketId: child.ticketId, error });
        skip('FAILED');
      }
    }
  }
  // A child's edges settle in the background after its stage move. The caller is about to move
  // the parent, whose own gate reads those edges, so settle them now. Idempotent: a second pass
  // changes and announces nothing.
  await Promise.all(
    cancelledIds.map((id) => onTicketStageEntered(id, actor.userId, {})),
  );
  return result;
}
