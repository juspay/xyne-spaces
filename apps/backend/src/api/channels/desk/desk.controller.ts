import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { checkAppDeskManager } from '@/api/integrations/app-desk.controller';
import { autoAssignSweepQueue } from '@/queues/autoAssignSweepQueue';
import { logger } from '@/utils/logger';

/** A desk's batch operations over tickets (DeskAutoAssignController before). */

/**
 * POST /channels/:channelId/desk/auto-assign-unassigned: asks for an auto-assign sweep of the
 * desk's unassigned tickets created inside `from`..`to` and answers 202 at once. The work runs on
 * the auto-assign sweep queue, through the same classification worker that assigns a new ticket.
 * Not synchronous on purpose: a desk backlog is unbounded.
 */
export const autoAssignUnassigned = controller(api.channels.desk.autoAssignUnassigned, async (input, reply) => {
  const { channelId } = input.params;
  try {
    const userId = input.user?.id;
    const workspaceId = input.user?.workspaceId;
    if (!userId || !workspaceId) throw new ContractError(401, { error: 'User not authenticated' });
    const verdict = await checkAppDeskManager(channelId, userId, workspaceId);
    if (!verdict.ok) throw new ContractError(verdict.status, { error: verdict.error });

    // The window is required: a press never silently means the desk's entire history.
    const createdFrom = new Date(input.body.from);
    const createdTo = new Date(input.body.to);
    if (Number.isNaN(createdFrom.getTime()) || Number.isNaN(createdTo.getTime())) {
      throw new ContractError(400, { error: 'Please provide a valid date range.', code: 'INVALID_RANGE' });
    }
    if (createdFrom > createdTo) throw new ContractError(400, { error: 'The start date must be before the end date.', code: 'INVALID_RANGE' });

    const { queued } = await autoAssignSweepQueue.enqueue({
      channelId,
      workspaceId,
      requestedBy: userId,
      createdFrom: createdFrom.toISOString(),
      createdTo: createdTo.toISOString(),
    });
    logger.info('[DeskAutoAssignController] autoAssignUnassigned requested', {
      channelId,
      userId,
      queued,
      createdFrom: createdFrom.toISOString(),
      createdTo: createdTo.toISOString(),
    });
    reply.status(202);
    return { status: queued ? ('queued' as const) : ('already_running' as const) };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DeskAutoAssignController] autoAssignUnassigned failed', { channelId, error: error instanceof Error ? error.message : error });
    throw new ContractError(500, { error: 'Failed to start auto-assignment', code: 'INTERNAL_ERROR' });
  }
});
