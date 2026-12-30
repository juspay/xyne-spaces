import { dispatchedClawRuns } from '@/services/dispatchedClawRuns';

/** The RUN_AGENT runs waiting for a result, by workflow execution and step. */
export const agentRuns = dispatchedClawRuns('automation:agent-run:');

/** Records a new run with its workspace, before it is dispatched, and returns the callback path that answers it. */
export async function registerAgentRun(workspaceId: string, executionId: string, stepName: string): Promise<string> {
  const runId = await agentRuns.registerIn(workspaceId, executionId, stepName);
  return `/api/internal/automations/claw-callback/${encodeURIComponent(executionId)}/${encodeURIComponent(stepName)}?runId=${runId}&workspaceId=${encodeURIComponent(workspaceId)}`;
}
