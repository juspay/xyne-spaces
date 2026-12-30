import { dispatchedClawRuns } from '@/services/dispatchedClawRuns';

/** The auto-draft runs waiting for a result, by conversation and channel. */
const runs = dispatchedClawRuns('autodraft:run:');

interface AutoDraftRunRef {
  conversationId: string;
  channelId: string;
  runId: string;
}

/** Records a new run, before it is dispatched, and returns the callback path that answers it. */
export async function registerAutoDraftRun(workspaceId: string, conversationId: string, channelId: string): Promise<string> {
  const runId = await runs.registerIn(workspaceId, conversationId, channelId);
  return `/api/internal/email/autodraft-callback/${encodeURIComponent(conversationId)}/${encodeURIComponent(channelId)}?runId=${runId}&workspaceId=${encodeURIComponent(workspaceId)}`;
}

/** The workspace of a run that waits for this conversation and channel's draft; null for any other. */
export const autoDraftRunWorkspace = (run: AutoDraftRunRef): Promise<string | null> =>
  runs.workspaceOf(run.runId, run.conversationId, run.channelId);

/** Whether this run was dispatched for this conversation and channel and has no result yet. */
export const isAutoDraftRunPending = (run: AutoDraftRunRef): Promise<boolean> =>
  runs.isPending(run.runId, run.conversationId, run.channelId);

/** Takes a pending run for its result; true for one caller only. */
export const claimAutoDraftRun = (run: AutoDraftRunRef): Promise<boolean> =>
  runs.claim(run.runId, run.conversationId, run.channelId);

/** Puts a claimed run back when its draft could not be saved, so it can be sent again. */
export const releaseAutoDraftRun = (run: AutoDraftRunRef): Promise<void> =>
  runs.release(run.runId, run.conversationId, run.channelId);
