import { logger } from '@/utils/logger';
import type { AutomationEvent } from '@/automations/types/automation-events';

export async function emitDomainEvent(
  event: AutomationEvent,
  workspaceId: string,
): Promise<void> {
  const [{ eventRouter }, { workflowRuntime }] = await Promise.all([
    import('@/automations/engine/event-router'),
    import('@/workflowsV2/runtime'),
  ]);

  // Never stored with a run, and sealed text cannot be written as JSON.
  const payload: Record<string, unknown> = { ...event.payload };
  delete payload['_transient'];
  const [automations, workflows] = await Promise.allSettled([
    eventRouter.emitToAutomations(event, workspaceId),
    workflowRuntime.dispatchEvent({
      type: event.type,
      payload,
      // `findActiveWorkflows` reads `workspaceId` from here to scope candidates.
      metadata: { workspaceId },
    }),
  ]);

  if (automations.status === 'rejected') {
    logger.error(
      `[events] automations failed for ${event.type} in workspace ${workspaceId}:`,
      automations.reason,
    );
  }
  if (workflows.status === 'rejected') {
    logger.error(
      `[events] workflows failed for ${event.type} in workspace ${workspaceId}:`,
      workflows.reason,
    );
  }
}
