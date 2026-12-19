import { processJob, type IndexJob, type PipelineDeps } from '@xyne/orchestrator';
import { IngestionStatus } from '@xyne/shared';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';
import { updateCollectionItemStatus } from '@/services/indexing/collectionItemStatus';
import { callSchema, channelSchema, fileSchema, mailSchema, projectSchema, ticketSchema, userSchema } from '@/vespa/src/types';

/** The tables one index job reads (its row and the thread, channel and people around it) or sets the status of. */
const INDEX_JOB_TABLES = ['Message', 'Conversation', 'Channel', 'Ticket', 'User', 'Project'] as const;

/**
 * The Prisma model whose row a job's docId names, for the schemas whose jobs may be queued without a workspace (e.g.
 * calls, callVespaQueue.ts): its workspaceId is the job's.
 */
const WORKSPACE_MODEL_BY_SCHEMA: Partial<Record<string, string>> = {
  [callSchema]: 'call',
  [mailSchema]: 'email',
  [projectSchema]: 'project',
  [ticketSchema]: 'ticket',
  [channelSchema]: 'channel',
  [userSchema]: 'user',
};

/**
 * The job's workspace: its own, else its row's (read as system, workspaceId only). Empty when neither is known: a
 * delete needs no read, and a row that is gone is reported by the fetch.
 */
async function indexJobWorkspace(job: IndexJob): Promise<string> {
  if (job.workspaceId) {
    return job.workspaceId;
  }
  const model = WORKSPACE_MODEL_BY_SCHEMA[job.schema];
  if (!model || job.jobType === 'delete') {
    return '';
  }
  return resolveWorkspaceIdFromModel(db, model, { id: job.docId }).catch(() => '');
}

/**
 * One job of the indexing orchestrator's lanes (services/indexing/orchestratorHost.ts): read its row, build and write
 * the document, enqueue its follow-ups, as the Vespa worker's service actor in the job's workspace. The same as
 * processVespaJobInWorkspace for the jobs the Vespa worker maps itself; without it every read is refused
 * ("No tenant scope"). A job queued without a workspace (calls) takes its row's. One with neither runs as before.
 */
export async function processIndexJobInWorkspace(job: IndexJob, deps: PipelineDeps): Promise<void> {
  const workspaceId = await indexJobWorkspace(job);
  if (!workspaceId) {
    return processJob(job, deps);
  }
  const scoped = workspaceId === job.workspaceId ? job : { ...job, workspaceId };
  return asService(
    [...INDEX_JOB_TABLES, 'Call', 'Email'],
    'indexing orchestrator lane: read one row and index it, in its workspace',
    'vespa-worker',
    workspaceId,
    async () => await processJob(scoped, deps),
  );
}

/**
 * A knowledge-base file's ingestion status, set as the file worker sets it: PROCESSING on a feed, COMPLETED on a feed
 * that indexed the content (a name-only feed leaves that to the full one), FAILED after the last attempt of any job.
 * In the job's workspace: FAILED is set from the lane's failed event, outside processIndexJobInWorkspace.
 */
export async function setIndexJobStatusInWorkspace(
  job: IndexJob,
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED',
): Promise<void> {
  if (job.schema !== fileSchema) {
    return;
  }
  const isFeed = job.jobType === 'feed';
  if (status === 'PROCESSING' && !isFeed) {
    return;
  }
  if (status === 'COMPLETED' && (!isFeed || job.nameOnly)) {
    return;
  }
  const update = async () => await updateCollectionItemStatus(job.docId, job.app, IngestionStatus[status]);
  if (!job.workspaceId) {
    return update();
  }
  return asService(
    ['CollectionItem'],
    'indexing orchestrator lane: set one file\'s ingestion status, in its workspace',
    'vespa-worker',
    job.workspaceId,
    update,
  );
}
