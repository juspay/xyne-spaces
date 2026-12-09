import { legacyExecutionTenant } from '@/bypassAcl/workflowServices';
import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { readAgentDispatch } from '@/workflowsV2/agents/claw-provider';
import { persistence, workflowRuntime } from '@/workflowsV2/runtime';
import { runAsWorkflowTenant, type WorkflowTenant } from '@/workflowsV2/tenant';

/**
 * A stale callback answers 200, not an error. Claw did nothing wrong, and a
 * non-2xx would have its recovery worker redeliver a payload we are discarding
 * on purpose.
 */

/** The step statuses that represent an open gate, matching the SDK's own check. */
const PARKED = new Set(['EXTERNAL_WAIT', 'REVIEW_WAIT']);

type ClawCallbackOutcome =
  | { kind: 'ignored'; reason: string }
  | { kind: 'resumed' }
  | { kind: 'not-found' };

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
 * **The run's tenant rides in the URL** (`workspaceId`, `userId`, stamped by
 * `buildCallbackUrl` at dispatch), so the scope opens straight away. A callback
 * dispatched before that change carries no tenant and falls back to reading it.
 *
 * Guarded by claw-auth's service assertion (claw/serviceAuth.ts) on its
 * typed route (api/internal/s2s.controller.ts), like the automations and SDLC callbacks: the
 * assertion is the authorization, and the execution id is not treated as a secret.
 * Throws ContractError for the 400, 404 and 500.
 */
export async function handleWorkflowClawCallback(
  params: { executionId: string },
  query: { nodePath?: unknown; attempt?: unknown; turn?: unknown; workspaceId?: unknown; userId?: unknown },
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
    const tenant: WorkflowTenant | null =
      typeof query.workspaceId === 'string' && typeof query.userId === 'string'
        ? { workspaceId: query.workspaceId, userId: query.userId }
        : await legacyExecutionTenant(executionId);

    const outcome = tenant
      ? await runAsWorkflowTenant(tenant, () => resumeParkedStep(tenant, executionId, nodePath, attempt, turn, payload))
      : ({ kind: 'not-found' } as const);

    if (outcome.kind === 'not-found') {
      // Not ours, not in that workspace, or deleted mid-run. All legitimate; 404 so claw
      // stops retrying against a run that no longer exists.
      logger.info(
        `[workflows] claw-callback: execution ${executionId} not found or not a workflow run — ignoring`,
      );
      throw new ContractError(404, { success: false, error: 'execution not found' });
    }
    return outcome.kind === 'ignored' ? { success: true, ignored: outcome.reason } : { success: true };
  } catch (err) {
    // The 404 decided above, answered as it is.
    if (err instanceof ContractError) throw err;
    logger.error(
      `[workflows] claw-callback failed execution=${executionId} node=${nodePath}:`,
      err,
    );
    throw new ContractError(500, { success: false, error: 'failed to resume execution' });
  }
}

/** Runs inside the run's tenant: every read below is scoped to its workspace. */
async function resumeParkedStep(
  tenant: WorkflowTenant,
  executionId: string,
  nodePath: string,
  attempt: number,
  turn: number | undefined,
  payload: Record<string, unknown>,
): Promise<ClawCallbackOutcome> {
  if (!(await persistence.getExecution(executionId))) return { kind: 'not-found' };

  // One indexed read on (executionId, stepName) — the node path addresses the gate directly.
  const gate = await persistence.getStep(executionId, nodePath);

  // Not parked means the run already reported and moved on: claw's recovery
  // worker re-delivering, or a duplicate POST.
  if (!gate || !PARKED.has(gate.status)) {
    logger.info(
      `[workflows] claw-callback: no open gate at ${nodePath} on execution ${executionId} `
      + '— already resumed or completed, ignoring',
    );
    return { kind: 'ignored', reason: 'gate not open' };
  }

  // The gate is open, but is it still on *this* run? A repair re-dispatch
  // re-parks the same step at the same node path, so a late callback from
  // the attempt we already rejected would otherwise be accepted here and
  // the workflow would proceed on a response that failed validation.
  const parked = readAgentDispatch(gate.data);
  if (!parked) {
    logger.info(
      `[workflows] claw-callback: ${nodePath} on execution ${executionId} is not waiting on an agent run — ignoring`,
    );
    return { kind: 'ignored', reason: 'not waiting on an agent run' };
  }
  // Same for a step that waits for replies: each turn re-parks the same
  // node, so an answer to an earlier turn must not land on a later one.
  if (parked.conversation && turn !== undefined && parked.conversation.turn !== turn) {
    logger.info(
      `[workflows] claw-callback: ${nodePath} on execution ${executionId} is on turn `
      + `${String(parked.conversation.turn)}, callback is for turn ${String(turn)} — superseded, ignoring`,
    );
    return { kind: 'ignored', reason: 'superseded turn' };
  }
  if (parked.attempt !== attempt) {
    logger.info(
      `[workflows] claw-callback: ${nodePath} on execution ${executionId} is on attempt `
      + `${String(parked.attempt)}, callback is for ${String(attempt)} — superseded, ignoring`,
    );
    return { kind: 'ignored', reason: 'superseded attempt' };
  }

  await workflowRuntime.resume(
    { userId: tenant.userId, workspaceId: tenant.workspaceId },
    executionId,
    { data: { action: 'approve', data: payload }, nodePath },
  );

  logger.info(
    `[workflows] claw-callback resumed execution=${executionId} node=${nodePath} attempt=${String(attempt)}`,
  );
  return { kind: 'resumed' };
}
