import { dispatchedClawRuns } from '@/services/dispatchedClawRuns';

/** The agent-step runs waiting for a result, by workflow execution and node path. */
export const workflowAgentRuns = dispatchedClawRuns('workflow:agent-run:');
