import { processJob, type IndexJob, type PipelineDeps } from '@xyne/orchestrator';
import { IngestionStatus } from '@xyne/shared';
import { asService } from '@/bypassAcl/base';
import { updateCollectionItemStatus } from '@/services/indexing/collectionItemStatus';
import { fileSchema } from '@/vespa/src/types';

/** The tables one index job reads (its row and the thread, channel and people around it) or sets the status of. */
const INDEX_JOB_TABLES = ['Message', 'Conversation', 'Channel', 'Ticket', 'User', 'Project'] as const;

/**
 * One job of the indexing orchestrator's lanes (services/indexing/orchestratorHost.ts): read its row, build and write
 * the document, enqueue its follow-ups, as the Vespa worker's service actor in the job's workspace. The same as
 * processVespaJobInWorkspace for the jobs the Vespa worker maps itself; without it every read is refused
 * ("No tenant scope"). A job without a workspace runs as before.
 */
export function processIndexJobInWorkspace(job: IndexJob, deps: PipelineDeps): Promise<void> {
  if (!job.workspaceId) {
    return processJob(job, deps);
  }
  return asService(
    [...INDEX_JOB_TABLES],
    'indexing orchestrator lane: read one row and index it, in its workspace',
    'vespa-worker',
    job.workspaceId,
    async () => await processJob(job, deps),
  );
}

/**
 * A knowledge-base file's ingestion status, set as the file worker sets it: PROCESSING on a feed, COMPLETED on a feed
 * that indexed the content (a name-only feed leaves that to the full one), FAILED after the last attempt of a feed.
 * An update or a delete that fails leaves the status as it is: the file's content is still indexed.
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
  if ((status === 'PROCESSING' || status === 'FAILED') && !isFeed) {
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
