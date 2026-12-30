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

  try {
    if (!runId || !(await agentRuns.isPending(runId, executionId, stepName))) {
      logger.warn(
        `[automations] claw-callback dropped: not a run waiting for execution=${executionId} step=${stepName} hasRunId=${!!runId}`,
      );
      return { success: true };
    }

    const [row, workflowExecution] = await Promise.all([
      db.workflowStep.findUnique({
        where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
        select: { data: true, updatedAt: true },
      }),
      db.workflowExecution.findUniqueOrThrow({
        where: { id: executionId },
        select: { workspaceId: true },
      }),
    ]);
    if (workflowExecution.workspaceId !== workspaceId) throw new Error('the run is not of its recorded workspace');

    // Only on a step that still waits, as it was read: one that failed, was cancelled, took this answer or
    // was asked again meanwhile keeps its own record.
    const data = parseRowData(row?.data);
    // The step names the run it waits for (run-agent.step.ts): an earlier try's result isn't the retry's.
    const isCurrent = data['waitsFor'] === runId;
    const stored = isCurrent && 'agentRawResult' in data;
    const { count } = !isCurrent || stored ? { count: 0 } : await db.workflowStep.updateMany({
      where: {
        workflowExecutionId: executionId,
        stepName,
        status: 'EXTERNAL_WAIT',
        updatedAt: row?.updatedAt,
        workflowExecution: { status: 'EXTERNAL_WAIT' },
      },
      data: { data: JSON.stringify({ ...data, agentRawResult: payload }) },
    });
    // One resume per dispatched run, however often its result comes.
    if (count > 0 || stored) await automationQueue.enqueueRun({ executionId }, { jobId: `claw-result-${runId}` });

    // Another delivery of it was faster: this one is sent again, and finds it stored.
    if (isCurrent && !stored && count === 0) {
      const now = await db.workflowStep.findUnique({
        where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
        select: { status: true, workflowExecution: { select: { status: true } } },
      });
      if (now?.status === 'EXTERNAL_WAIT' && now.workflowExecution.status === 'EXTERNAL_WAIT') throw new Error('the step changed while its result was stored');
    }

    // Last: until the result is stored and the run resumes, the same result may be sent again.
    await agentRuns.claim(runId, executionId, stepName).catch((err: unknown) =>
      logger.warn(`[automations] claw-callback: run not cleared execution=${executionId} step=${stepName}:`, { error: err }),
    );

    logger.info(
      count > 0
        ? `[automations] claw-callback stored payload + enqueued resume execution=${executionId} step=${stepName}`
        : `[automations] claw-callback dropped: the step no longer waits execution=${executionId} step=${stepName}`,
    );
    return { success: true };
  } catch (err) {
    logger.error(
      `[automations] claw-callback failed execution=${executionId} step=${stepName}:`,
      { error: err },
    );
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
