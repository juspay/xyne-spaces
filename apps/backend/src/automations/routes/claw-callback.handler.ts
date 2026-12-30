import { ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { automationQueue } from '../queue/automation.queue';
import { agentRuns } from '../services/agent-run-store';
import { savedClawResult, type ClawRunResult } from '@/services/clawRunResult';

/**
 * The workspace recorded for the run this callback answers: its texts are stored under that
 * workspace's key. 410 for a run that isn't waiting (answered already, too old, or unknown).
 */
export async function waitingAutomationRun(input: { params: unknown; query: unknown }): Promise<{ workspaceId: string }> {
  // Both checked against the route's contract before this runs.
  const { executionId, stepName } = input.params as { executionId: string; stepName: string };
  const { runId } = input.query as { runId?: string };
  const workspaceId = runId ? await agentRuns.workspaceOf(runId, executionId, stepName) : null;
  if (!workspaceId) {
    logger.warn(`[automations] claw-callback refused: not a run waiting for execution=${executionId} step=${stepName} hasRunId=${!!runId}`);
    throw new ContractError(410, { success: false, error: 'not a waiting run' });
  }
  return { workspaceId };
}

/**
 * Claw's result for an automation's parked RUN_AGENT step (POST
 * /api/internal/automations/claw-callback/:executionId/:stepName?runId=, api/internal/s2s.controller.ts):
 * stored on the step, and the run resumed. Dropped unless it is the first result of a run Spaces
 * dispatched for this execution and step (agent-run-store). Throws ContractError for the 500.
 */
export async function handleClawCallback(
  params: { executionId: string; stepName: string; runId?: string; workspaceId: string },
  body: ClawRunResult,
): Promise<{ success: true }> {
  const { executionId, stepName, runId, workspaceId } = params;
  const payload = savedClawResult(body);

  let claimed = false;
  try {
    claimed = !!runId && (await agentRuns.claim(runId, executionId, stepName));
    if (!claimed) {
      logger.warn(
        `[automations] claw-callback dropped: not a run waiting for execution=${executionId} step=${stepName} hasRunId=${!!runId}`,
      );
      return { success: true };
    }

    const [existingRow, workflowExecution] = await Promise.all([
      db.workflowStep.findUnique({
        where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
        select: { data: true },
      }),
      db.workflowExecution.findUniqueOrThrow({
        where: { id: executionId },
        select: { workspaceId: true },
      }),
    ]);
    if (workflowExecution.workspaceId !== workspaceId) throw new Error('the run is not of its recorded workspace');
    if (!existingRow) {
      logger.warn(
        `[automations] claw-callback: no workflow_step row for execution=${executionId} step=${stepName} — proceeding with empty existing data`,
      );
    }

    const existing = parseRowData(existingRow?.data);
    const merged = { ...existing, agentRawResult: payload };

    await db.workflowStep.upsert({
      where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
      create: {
        workflowExecutionId: executionId,
        stepName,
        stepExecutorType: 'RUN_AGENT',
        status: 'EXTERNAL_WAIT',
        data: JSON.stringify(merged),
        workspaceId: workflowExecution.workspaceId,
      },
      update: {
        data: JSON.stringify(merged),
      },
    });

    await automationQueue.enqueueRun({ executionId });

    logger.info(
      `[automations] claw-callback stored payload + enqueued resume execution=${executionId} step=${stepName}`,
    );
    return { success: true };
  } catch (err) {
    logger.error(
      `[automations] claw-callback failed execution=${executionId} step=${stepName}:`,
      { error: err },
    );
    if (claimed && runId) {
      await agentRuns.release(runId, executionId, stepName).catch((releaseErr: unknown) =>
        logger.error(`[automations] claw-callback: run not released execution=${executionId} step=${stepName}:`, { error: releaseErr }),
      );
    }
    throw new ContractError(500, { success: false, error: 'failed to persist callback' });
  }
}

function parseRowData(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
