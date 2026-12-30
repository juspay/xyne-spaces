import { buildDocument, processJob, type BuildDeps, type BuildItem, type DocFields, type IndexJob, type PipelineDeps, type WriteItem } from '@xyne/orchestrator';
import { IngestionStatus } from '@xyne/shared';
import { asService } from '@/bypassAcl/base';
import { sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { decodeRow } from '@/services/indexing/wireRow';
import { recordAccessRefreshFailure } from '@/services/otel/vespaMetrics';
import { isAccessUpdate } from '@/zero/vespa-injection/core/accessUpdate';
import type { CRUDService } from '@/vespa/src/services/crudService';
import { fileSchema, type InsertDocument, type VespaSchema } from '@/vespa/src/types';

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
  if (status === 'FAILED' && isAccessUpdate(job)) {
    recordAccessRefreshFailure('job');
  }
  const isFeed = job.jobType === 'feed';
  if ((status === 'PROCESSING' || status === 'FAILED') && !isFeed) {
    return;
  }
  if (status === 'COMPLETED' && (!isFeed || job.nameOnly)) {
    return;
  }
  const update = async () => {
    const { updateCollectionItemStatus } = await import('@/services/indexing/collectionItemStatus');
    await updateCollectionItemStatus(job.docId, job.app, IngestionStatus[status]);
  };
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

/** `fn` as the Vespa worker's service actor in `workspaceId`; without one it runs as it is. */
function inIndexWorkspace<T>(workspaceId: string | undefined, reason: string, fn: () => Promise<T>): Promise<T> {
  if (!workspaceId) return fn();
  return asService([...INDEX_JOB_TABLES], reason, 'vespa-worker', workspaceId, fn);
}

/**
 * The orchestrator server's build of one fetched row (POST /index `build`), in the job's workspace. The server reads
 * no database: the scope is the one the document's encryption calls (shape, seal, twins) are made in.
 */
export function buildIndexItemInWorkspace(item: BuildItem, deps: BuildDeps): Promise<void> {
  const row = decodeRow(item.row) as DocFields;
  return inIndexWorkspace(item.job.workspaceId, 'indexing orchestrator server: build one fetched row, in its workspace', async () => {
    await buildDocument(item.job, row, deps);
  });
}

/** The orchestrator server's put / update of one document, sealed for the gateway first, in its workspace. */
export function writeIndexItemInWorkspace(crud: CRUDService, item: WriteItem, schema: VespaSchema) {
  return inIndexWorkspace(item.workspaceId, 'indexing orchestrator server: seal and write one document, in its workspace', async () => {
    const fields = await sealForVespaGateway(item.fields ?? {}, { workspaceId: item.workspaceId });
    if (item.op === 'put') {
      const document = { ...fields, docId: item.docId } as unknown as InsertDocument;
      const [result] = await crud.insert([document], schema, { workspaceId: item.workspaceId });
      return result;
    }
    const update = { docId: item.docId, fields, workspaceId: item.workspaceId };
    const [result] = await crud.update([update], schema, item.create ? { create: true } : undefined);
    return result;
  });
}
