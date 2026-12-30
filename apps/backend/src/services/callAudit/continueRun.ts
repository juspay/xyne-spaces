import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { TERMINAL_EXECUTION_STATUSES } from '@/workflowsV2/constants';
import { persistence, workflowRuntime } from '@/workflowsV2/runtime';
import { leafStepId } from '@/workflowsV2/utils';
import { UNFINISHED } from './types';

/** The statuses of a step that waits, as the SDK checks them. */
const WAITING = ['EXTERNAL_WAIT', 'REVIEW_WAIT'];

/**
 * Lets a run go on once every audit its step waits for has finished (queues/callAuditQueue.ts). Called
 * after each of them: all but the last find others still to do. Throws while the step has not saved
 * that it waits, so the job tries again.
 *
 * `deliver`, not `resume`: nobody approves here, so there is no person whose role could be checked.
 * The runtime takes a delivery only for a step that waits on another system.
 */
export async function continueRunAfterAudit(auditId: string): Promise<void> {
  const audit = await db.callAudit.findUniqueOrThrow({
    where: { id: auditId },
    select: { workflowExecutionId: true, workflowStepName: true },
  });
  const left = await db.callAudit.count({ where: { ...audit, status: { in: UNFINISHED } } });
  if (left > 0) return;
  const { workflowExecutionId: executionId, workflowStepName: nodePath } = audit;
  const execution = await persistence.getExecution(executionId);
  if (!execution || TERMINAL_EXECUTION_STATUSES.some((status) => status === execution.status)) {
    logger.info(`[CALL-AUDIT] audit ${auditId}: run ${executionId} has ended, nothing to continue`);
    return;
  }
  const step = await persistence.getStep(executionId, nodePath);
  if (step?.status === 'COMPLETED') return;
  // Checked here: the runtime takes a step that has not saved its wait yet for one already answered.
  if (!step || !WAITING.includes(step.status)) {
    throw new Error(`Step ${nodePath} of run ${executionId} is not waiting for its call audit yet`);
  }
  const outcome = await workflowRuntime.deliver(
    { executionId, stepId: leafStepId(nodePath), nodePath },
    { payload: { auditId }, deliveryId: auditId },
  );
  // Ignored: it was told already, maybe by another audit that finished at the same moment.
  if (outcome.kind !== 'applied' && outcome.kind !== 'ignored') {
    throw new Error(`Run ${executionId} did not take the call audit at ${nodePath}: ${outcome.kind}`);
  }
  logger.info(`[CALL-AUDIT] audit ${auditId} continued run=${executionId} node=${nodePath} (${outcome.kind})`);
}
