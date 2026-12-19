import { DocNotFoundError, processJob, type IndexJob, type PipelineDeps } from '@xyne/orchestrator';
import { IngestionStatus } from '@xyne/shared';
import { asService, asSystem, type TableName } from '@/bypassAcl/base';
import { db } from '@/database/client';
import { updateCollectionItemStatus } from '@/services/indexing/collectionItemStatus';
import {
  appSchema,
  callSchema,
  channelSchema,
  fileSchema,
  mailSchema,
  messageSchema,
  projectSchema,
  SubApp,
  ticketSchema,
  userSchema,
} from '@/vespa/src/types';

/** The tables one index job reads (its row and the thread, channel and people around it) or sets the status of. */
const INDEX_JOB_TABLES = ['Message', 'Conversation', 'Channel', 'Ticket', 'User', 'Project'] as const;

/** A row by its Prisma delegate, model name and lookup, for its workspaceId. */
type RowRef = { delegate: string; table: TableName; where: Record<string, unknown> };

/**
 * The row a job's docId names, looked up as the fetchers look it up (fetchDataBySchema; a file per sub-app): its
 * workspaceId is the job's when the job was queued without one (calls, emails, knowledge-base files, moved messages...).
 * Null for a schema or sub-app with no such row.
 */
function jobRow(job: IndexJob): RowRef | null {
  const byId = { id: job.docId };
  switch (job.schema) {
    case callSchema:
      return { delegate: 'call', table: 'Call', where: byId };
    case mailSchema:
      return { delegate: 'email', table: 'Email', where: byId };
    case projectSchema:
      return { delegate: 'project', table: 'Project', where: byId };
    case ticketSchema:
      return { delegate: 'ticket', table: 'Ticket', where: byId };
    case channelSchema:
      return { delegate: 'channel', table: 'Channel', where: byId };
    case userSchema:
      return { delegate: 'user', table: 'User', where: byId };
    case appSchema:
      return { delegate: 'apps', table: 'Apps', where: byId };
    case messageSchema:
      return { delegate: 'message', table: 'Message', where: { messageId: job.docId } };
    case fileSchema:
      switch (job.app) {
        case SubApp.CANVAS:
          return { delegate: 'canvas', table: 'Canvas', where: byId };
        case SubApp.TRANSCRIPT:
          return { delegate: 'call', table: 'Call', where: byId };
        case SubApp.RCA:
          return { delegate: 'rCA', table: 'RCA', where: byId };
        case SubApp.COLLECTIONS:
          return { delegate: 'collectionItem', table: 'CollectionItem', where: { fileId: job.docId, isLatest: true } };
        case SubApp.CHAT_ATTACHMENT:
        case SubApp.TICKET_ATTACHMENT:
          return { delegate: 'messageAttachment', table: 'MessageAttachment', where: byId };
        default:
          return null;
      }
    default:
      return null;
  }
}

/**
 * The job's workspace: its own, else its row's (read as system, workspaceId only). Empty when there is nothing to
 * look up (a delete reads no row; a schema with no row). Null when the row is gone.
 */
async function indexJobWorkspace(job: IndexJob): Promise<string | null> {
  if (job.workspaceId) {
    return job.workspaceId;
  }
  const ref = job.jobType === 'delete' ? null : jobRow(job);
  if (!ref) {
    return '';
  }
  const delegate = (db as unknown as Record<string, { findFirst(args: object): Promise<{ workspaceId: string | null } | null> }>)[ref.delegate];
  if (!delegate) {
    return '';
  }
  const row = await asSystem(
    [ref.table],
    'indexing orchestrator lane: the workspace of a job queued without one (workspaceId only)',
    async () => await delegate.findFirst({ where: ref.where, select: { workspaceId: true } }),
  );
  return row?.workspaceId || null;
}

/**
 * One job of the indexing orchestrator's lanes (services/indexing/orchestratorHost.ts): read its row, build and write
 * the document, enqueue its follow-ups, as the Vespa worker's service actor in the job's workspace. The same as
 * processVespaJobInWorkspace for the jobs the Vespa worker maps itself; without it every read is refused
 * ("No tenant scope"). A job queued without a workspace takes its row's. One with neither runs as before.
 */
export async function processIndexJobInWorkspace(job: IndexJob, deps: PipelineDeps): Promise<void> {
  const workspaceId = await indexJobWorkspace(job);
  if (workspaceId === null) {
    // The row is gone: retried as a missing row is (it may not have committed yet), then failed.
    throw new DocNotFoundError(`${job.schema}/${job.docId} not found`);
  }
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
  // The same workspace the job ran in (FAILED comes from the lane's failed event, with the job as queued).
  const workspaceId = await indexJobWorkspace(job);
  if (!workspaceId) {
    return update();
  }
  return asService(
    ['CollectionItem'],
    'indexing orchestrator lane: set one file\'s ingestion status, in its workspace',
    'vespa-worker',
    workspaceId,
    update,
  );
}
