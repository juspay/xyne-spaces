import { findWorkflowExecutionForCallback } from '@/bypassAcl/workflowServices';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { runInRequestContext } from '@/database/tenant/context';
import { WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import { resumeWorkflowClawCallback } from '@/bypassAcl/workflowOperations';
import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { workflowAgentRuns } from './agent-runs';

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
 * Guarded by claw-auth's service assertion (claw/serviceAuth.ts) on its
 * typed route (api/internal/s2s.controller.ts), like the automations and SDLC callbacks, and
 * answered only for a run recorded at dispatch (agent-runs.ts).
 * Throws ContractError for the 400, 404 and 500.
 */
export async function handleWorkflowClawCallback(
  params: { executionId: string },
  query: { runId?: string; nodePath?: unknown; attempt?: unknown; turn?: unknown; workspaceId?: string; userId?: string },
  body: unknown,
): Promise<{ success: true; ignored?: string }> {
  const { executionId } = params;
  const { runId } = query;
  const nodePath = typeof query.nodePath === 'string' ? query.nodePath : undefined;
  const attempt = Number(query.attempt);
  // Which turn of a step's conversation this answers, when the step keeps one.
  const turn = typeof query.turn === 'string' ? Number(query.turn) : undefined;
  const payload = (body ?? {}) as Record<string, unknown>;

  if (!nodePath || !Number.isInteger(attempt)) {
    throw new ContractError(400, { success: false, error: 'missing nodePath or attempt' });
  }

  try {
    if (!runId || !(await workflowAgentRuns.isPending(runId, executionId, nodePath))) {
      logger.warn(
        `[workflows] claw-callback dropped: not a run waiting for execution=${executionId} node=${nodePath} hasRunId=${String(!!runId)}`,
      );
      return { success: true, ignored: 'not a waiting run' };
    }

    // Resolve which tenant to become BEFORE opening a scope. `db` scopes every
    // read to the ambient workspace, and a callback arrives with nothing but an
    // id — the same ordering constraint the worker has.
    const execution = await findExecution(executionId, query.workspaceId, query.userId);

    if (!execution) {
      // Not ours, or deleted mid-run. Both are legitimate; 404 so claw stops
      // retrying against a run that no longer exists.
      logger.info(
        `[workflows] claw-callback: execution ${executionId} not found or not a workflow run — ignoring`,
      );
      throw new ContractError(404, { success: false, error: 'execution not found' });
    }

    const outcome = await resumeWorkflowClawCallback(execution, executionId, nodePath, attempt, turn, payload);
    if (outcome.kind === 'ignored') return { success: true, ignored: outcome.reason };
    // The gate is closed by now, so a run that can't be taken off the record is harmless.
    await workflowAgentRuns.claim(runId, executionId, nodePath).catch((err: unknown) =>
      logger.warn(`[workflows] claw-callback: run not cleared execution=${executionId} node=${nodePath}:`, { error: err }),
    );
    return { success: true };
  } catch (err) {
    // The 404 decided above, answered as it is.
    if (err instanceof ContractError) throw err;
    logger.error(
      `[workflows] claw-callback failed execution=${executionId} node=${nodePath ?? '?'}:`,
      { error: err },
    );
    throw new ContractError(500, { success: false, error: 'failed to resume execution' });
  }
}

/**
 * The run's workspace and creator, read in the workspace the callback URL carries (none: not found).
 * Read as the run's creator (their table ACLs) when there is one who can still act; else (cron and
 * event runs have no creator) for the workspace.
 */
async function findExecution(
  executionId: string,
  workspaceId: string | undefined,
  userId: string | undefined,
): Promise<{ workspaceId: string; createdBy: string | null } | null> {
  if (!workspaceId) return null;
  const identity = userId ? await getUserIdentityData(userId, workspaceId) : null;
  if (!identity) return findWorkflowExecutionForCallback(executionId, workspaceId);
  return runInRequestContext(identityRequest(identity), () =>
    db.workflowExecution.findUnique({
      where: { id: executionId, workflowType: WORKFLOWS_TYPE },
      select: { workspaceId: true, createdBy: true },
    }),
  );
}
