import { findWorkflowExecutionForCallback } from '@/bypassAcl/workflowServices';
import { resumeWorkflowClawCallback } from '@/bypassAcl/workflowOperations';
import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';

/**
 * A stale callback answers 200, not an error. Claw did nothing wrong, and a
 * non-2xx would have its recovery worker redeliver a payload we are discarding
 * on purpose.
 */

/**
 * Claw's completion callback for a parked agent step.
 *
 * Claw POSTs here when a dispatched run finishes. The body is claw's result
 * envelope (`{status, result, attachments, error}`), handed to the SDK as an
 * opaque resume payload; `ClawAgentProvider.collect()` reads it back on the
 * other side.
 *
 * **The gate is addressed by node path; the attempt number says whether it is
 * still current.** A repair re-dispatch re-parks the same step at the same node
 * path, so the path alone cannot distinguish a live callback from a superseded
 * one. Both checks are cheap: one indexed read, one integer comparison.
 *
 * Guarded by the S2S key check (INTERNAL_S2S_KEY or XYNE_CLAW_S2S_KEY) on its
 * typed route (api/internal/s2s.controller.ts), like the automations and SDLC callbacks: the
 * S2S key is the authorization, and the execution id is not treated as a secret.
 * Throws ContractError for the 400, 404 and 500.
 */
export async function handleWorkflowClawCallback(
  params: { executionId: string },
  query: { nodePath?: unknown; attempt?: unknown; turn?: unknown },
  body: unknown,
): Promise<{ success: true; ignored?: string }> {
  const { executionId } = params;
  const nodePath = typeof query.nodePath === 'string' ? query.nodePath : undefined;
  const attempt = Number(query.attempt);
  // Which turn of a step's conversation this answers, when the step keeps one.
  const turn = typeof query.turn === 'string' ? Number(query.turn) : undefined;
  const payload = (body ?? {}) as Record<string, unknown>;

  if (!nodePath || !Number.isInteger(attempt)) {
    throw new ContractError(400, { success: false, error: 'missing nodePath or attempt' });
  }

  try {
    // Resolve which tenant to become BEFORE opening a scope. `db` scopes every
    // read to the ambient workspace, and a callback arrives with nothing but an
    // id — the same ordering constraint the worker has.
    const execution = await findWorkflowExecutionForCallback(executionId);

    if (!execution) {
      // Not ours, or deleted mid-run. Both are legitimate; 404 so claw stops
      // retrying against a run that no longer exists.
      logger.info(
        `[workflows] claw-callback: execution ${executionId} not found or not a workflow run — ignoring`,
      );
      throw new ContractError(404, { success: false, error: 'execution not found' });
    }

    const outcome = await resumeWorkflowClawCallback(execution, executionId, nodePath, attempt, turn, payload);
    return outcome.kind === 'ignored' ? { success: true, ignored: outcome.reason } : { success: true };
  } catch (err) {
    // The 404 decided above, answered as it is.
    if (err instanceof ContractError) throw err;
    logger.error(
      `[workflows] claw-callback failed execution=${executionId} node=${nodePath ?? '?'}:`,
      err,
    );
    throw new ContractError(500, { success: false, error: 'failed to resume execution' });
  }
}
