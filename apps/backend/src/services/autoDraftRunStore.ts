import { dispatchedClawRuns } from '@/services/dispatchedClawRuns';

/** The auto-draft runs waiting for a result, by conversation and channel. */
const runs = dispatchedClawRuns('autodraft:run:');

interface AutoDraftRunRef {
  conversationId: string;
  channelId: string;
  runId: string;
}

/** Records a new run, before it is dispatched, and returns the callback path that answers it. */
export async function registerAutoDraftRun(conversationId: string, channelId: string): Promise<string> {
  const runId = await runs.register(conversationId, channelId);
  return `/api/internal/email/autodraft-callback/${encodeURIComponent(conversationId)}/${encodeURIComponent(channelId)}?runId=${runId}`;
}

/** Whether this run was dispatched for this conversation and channel and has no result yet. */
export const isAutoDraftRunPending = (run: AutoDraftRunRef): Promise<boolean> =>
  runs.isPending(run.runId, run.conversationId, run.channelId);

/** Takes a pending run for its result; true for one caller only. */
export const claimAutoDraftRun = (run: AutoDraftRunRef): Promise<boolean> =>
  runs.claim(run.runId, run.conversationId, run.channelId);
