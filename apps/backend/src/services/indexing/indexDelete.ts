import type { VespaSchema } from '@/vespa/src/types';
import { orchestratorWrites } from './orchestratorClient';

export interface IndexDeleteJob {
  schema: string;
  docId: string;
  workspaceId?: string | null;
}

/**
 * Why a delete job must not remove its document from the search index, or null when it may: the indexed document
 * belongs to a workspace other than the job's. A document that is not in the index, or that carries no workspace,
 * leaves the delete to run.
 */
export async function indexDeleteSkipReason(job: IndexDeleteJob): Promise<string | null> {
  const document = await orchestratorWrites.getDocument(job.docId, job.schema as VespaSchema);
  const documentWorkspaceId = (document?.fields as { workspaceId?: unknown } | undefined)?.workspaceId;
  if (typeof documentWorkspaceId !== 'string' || !documentWorkspaceId) {
    return null;
  }
  if (documentWorkspaceId === job.workspaceId) {
    return null;
  }
  return `${job.schema}/${job.docId} is indexed in workspace ${documentWorkspaceId}; job workspace: ${job.workspaceId || 'none'}`;
}
