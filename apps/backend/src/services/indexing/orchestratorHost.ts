import type { Server } from 'node:http';
import type Bull from 'bull';
import {
  plainIndexSecurity,
  startOrchestrator,
  startSearchServer,
  type DocFields,
  type Fetcher,
  type IndexJob,
  type IndexSecurity,
  type Lane,
  type Orchestrator,
  type OrchestratorOptions,
  type Shaper,
  type VespaWriter,
} from '@xyne/orchestrator';
import { IngestionStatus } from '@xyne/shared';
import { config } from '@/config/env';
import { runWithDekPassthrough } from '@/services/encryption';
import { indexesBehindEncryption, sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { logger } from '@/utils/logger';
import vespaClient from '@/vespa/client';
import VespaClient from '@/vespa/src/client/vespaClient';
import {
  appSchema,
  callSchema,
  channelSchema,
  fileSchema,
  mailSchema,
  messageSchema,
  projectSchema,
  ticketSchema,
  userSchema,
  type InsertDocument,
  type VespaSchema,
} from '@/vespa/src/types';
import type { VespaJob } from '@/zero/vespa-injection/core/types';
import { fetchMessage, type MessageRow } from './fetchMessage';
import { shapeMessage } from './shapeMessage';
import { fetchTicket, type TicketRow } from './fetchTicket';
import { shapeTicket } from './shapeTicket';
import { fetchChannel, type ChannelRow } from './fetchChannel';
import { buildChannelDoc } from './buildChannelDoc';
import { buildUserDoc, fetchUser, type UserRow } from './fetchUser';
import {
  fetchApp,
  fetchCall,
  fetchEmail,
  fetchProject,
  shapeApp,
  shapeCall,
  shapeEmail,
  shapeProject,
  type PlainRow,
} from './plainSchemas';
import { messageFollowUps, syncThread, THREAD_SCHEMA } from './syncThread';
import { fetchFile, shapeFile } from './fetchFile';
import { updateCollectionItemStatus } from './collectionItemStatus';

/** The schemas the orchestrator indexes; jobs for every other schema stay with the Vespa worker's mapper. */
const ORCHESTRATED_SCHEMAS = new Set<string>([
  messageSchema,
  ticketSchema,
  channelSchema,
  userSchema,
  projectSchema,
  appSchema,
  callSchema,
  mailSchema,
  fileSchema,
]);

/** Priority of a handed-off job whose Bull job named none, as the backend's Vespa queues use. */
const DEFAULT_JOB_PRIORITY = 5;

let orchestrator: Orchestrator | null = null;
let searchServer: Server | null = null;

/** Whether a Vespa queue of the backend is one of its backfill queues. */
function isBackfillQueue(queueName: string): boolean {
  if (queueName === config.vespa.backfillFileQueueName) {
    return true;
  }
  const backfillQueues = config.vespa.backfillQueueNames.split(',').map(name => name.trim());
  return backfillQueues.includes(queueName);
}

/**
 * The lanes this process serves: ORCHESTRATOR_LANES when set (`none`: it only hands jobs off), else those of the Vespa
 * workers it runs, live or backfill by their queues.
 */
function lanesOfThisProcess(): Lane[] {
  const named = config.vespa.orchestratorLanes;
  if (named === 'none') {
    return [];
  }
  if (named) {
    const namedLanes = named.split(',') as Lane[];
    return [...new Set(namedLanes)];
  }

  const lanes: Lane[] = [];
  if (config.vespaWorkerEnabled) {
    if (isBackfillQueue(config.vespa.workerQueueName)) {
      lanes.push('backfill');
    } else {
      lanes.push('live');
    }
  }
  if (config.vespaFileWorkerEnabled) {
    if (isBackfillQueue(config.vespa.fileQueueName)) {
      lanes.push('backfill-files');
    } else {
      lanes.push('live-files');
    }
  }
  return lanes;
}

/** ORCHESTRATOR_CONCURRENCY as the package takes it: one number for every lane, or per lane (default 1). */
function laneConcurrency(): number | Partial<Record<Lane, number>> | undefined {
  const raw = config.vespa.orchestratorConcurrency;
  if (!raw) {
    return undefined;
  }
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  const perLane: Partial<Record<Lane, number>> = {};
  for (const entry of raw.split(',')) {
    const [lane, count] = entry.split('=');
    perLane[lane as Lane] = Number(count);
  }
  return perLane;
}

/** Whether this process runs a Vespa worker, which hands its jobs to the orchestrator. */
function handsJobsOff(): boolean {
  return config.vespaWorkerEnabled || config.vespaFileWorkerEnabled;
}

/**
 * With client encryption on, jobs read rows as stored, so encrypted columns (message content, ticket descriptions, RCA
 * and call fields) stay the encryption service's ciphertext and only that service and the transformer see the
 * plaintext: text is built behind it (compose templates, file extraction). With it off, they read as the rest of the
 * backend does.
 */
function readStoredValues(): boolean {
  return config.enc.enableDbEncryption && config.enc.apiClientEncryptionEnabled;
}

/** Runs a job as stored values (see readStoredValues), or as the rest of the backend reads. */
function runJobInContext<T>(run: () => Promise<T>): Promise<T> {
  if (readStoredValues()) {
    return runWithDekPassthrough(run);
  }
  return run();
}

/**
 * A knowledge-base file's ingestion status, set as the file worker sets it: PROCESSING on a feed, COMPLETED on a feed
 * that indexed the content (a name-only feed leaves that to the full one), FAILED after the last attempt of any job.
 */
async function onStatus(job: IndexJob, status: 'PROCESSING' | 'COMPLETED' | 'FAILED'): Promise<void> {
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
  await updateCollectionItemStatus(job.docId, job.app, IngestionStatus[status]);
}

/**
 * Shapes as the plain security does; then a document still carrying the encryption service's ciphertext (read as stored,
 * or composed) is re-encrypted to the Vespa gateway, which opens it before hashing.
 */
function gatewaySealed(security: IndexSecurity): IndexSecurity {
  async function protect(job: IndexJob, doc: DocFields): Promise<DocFields> {
    const protectedDoc = await security.protect(job, doc);
    return sealForVespaGateway(protectedDoc);
  }
  return { ...security, protect };
}

/** The workspace of the row a document was built from. */
function workspaceOfRow(schema: string, row: Record<string, unknown>): string | undefined {
  if (schema === messageSchema) {
    return (row as MessageRow).message.workspaceId;
  }
  if (schema === ticketSchema) {
    return (row as TicketRow).ticket.workspaceId;
  }
  if (schema === channelSchema) {
    return (row as ChannelRow).workspaceId;
  }
  if (schema === userSchema) {
    return (row as UserRow).user.workspaceId;
  }
  const plainRow = (row as PlainRow<{ workspaceId?: string | null }>).row;
  return plainRow?.workspaceId || undefined;
}

/**
 * The workspace a document is written under, sent so the encryption gateway need not read Vespa. As the Vespa worker
 * picks it: the document's own workspaceId, else its row's; the job's only when neither has one.
 */
function writeWorkspaceOf(job: IndexJob, doc: Record<string, unknown>, row: Record<string, unknown>): string | undefined {
  if (typeof doc.workspaceId === 'string' && doc.workspaceId) {
    return doc.workspaceId;
  }
  const rowWorkspace = workspaceOfRow(job.schema, row);
  if (rowWorkspace) {
    return rowWorkspace;
  }
  if (job.workspaceId) {
    return job.workspaceId;
  }
  return undefined;
}

/** Writes as the Vespa worker does: a feed inserts, an update assigns (upserting with `create`), a delete removes. */
async function writeToVespa(job: IndexJob, doc: DocFields, row: DocFields): Promise<void> {
  const schema = job.schema as VespaSchema;
  const workspaceId = writeWorkspaceOf(job, doc, row);

  let result;
  if (job.jobType === 'update') {
    const update: { docId: string; fields: DocFields; workspaceId?: string } = { docId: job.docId, fields: doc };
    if (workspaceId) {
      update.workspaceId = workspaceId;
    }
    const updateOptions = job.create ? { create: true } : undefined;
    [result] = await vespaClient.crudService.update([update], schema, updateOptions);
  } else {
    [result] = await vespaClient.crudService.insert([doc as unknown as InsertDocument], schema, { workspaceId });
  }

  if (!result?.success) {
    throw new Error(`Failed to write ${schema}/${job.docId}: ${result?.error}`);
  }
}

async function deleteFromVespa(job: IndexJob): Promise<void> {
  await vespaClient.crudService.delete(job.docId, job.schema as VespaSchema);
}

const vespa: VespaWriter = { write: writeToVespa, delete: deleteFromVespa };

function fetchers(): Record<string, Fetcher> {
  return {
    [messageSchema]: fetchMessage,
    [ticketSchema]: fetchTicket,
    [channelSchema]: fetchChannel,
    [userSchema]: fetchUser,
    [projectSchema]: fetchProject,
    [appSchema]: fetchApp,
    [callSchema]: fetchCall,
    [mailSchema]: fetchEmail,
    [fileSchema]: fetchFile,
  };
}

function shapeMessageRow(row: DocFields): Promise<DocFields> {
  return shapeMessage(row as MessageRow);
}

function shapeTicketRow(row: DocFields): Promise<DocFields> {
  return shapeTicket(row as TicketRow);
}

// Channels and users index no encrypted column, so their documents are built straight from the row.
function buildChannelRow(row: DocFields): DocFields {
  return buildChannelDoc(row as ChannelRow);
}

function buildUserRow(row: DocFields): DocFields {
  return buildUserDoc(row as UserRow);
}

function shapers(): Record<string, Shaper> {
  return {
    [messageSchema]: shapeMessageRow,
    [ticketSchema]: shapeTicketRow,
    [channelSchema]: buildChannelRow,
    [userSchema]: buildUserRow,
    [projectSchema]: shapeProject,
    [appSchema]: shapeApp,
    [callSchema]: shapeCall,
    [mailSchema]: shapeEmail,
    [fileSchema]: shapeFile,
  };
}

function redisConnection(): OrchestratorOptions['connection'] {
  const connection: { host: string; port: number; password?: string; tls?: { rejectUnauthorized: boolean } } = {
    host: config.redis.host,
    port: config.redis.port,
  };
  if (config.redis.password) {
    connection.password = config.redis.password;
  }
  if (config.redis.tls) {
    connection.tls = { rejectUnauthorized: false };
  }
  return connection;
}

function logOrchestratorError(message: string, error: unknown): void {
  logger.error(message, error);
}

function logStarted(lanes: Lane[]): void {
  const schemas = [...ORCHESTRATED_SCHEMAS].join(', ');
  if (lanes.length === 0) {
    logger.info(`[ORCHESTRATOR] Handing ${schemas} jobs off; no lanes here (ORCHESTRATOR_LANES=none)`);
    return;
  }
  const concurrency = config.vespa.orchestratorConcurrency ?? 1;
  logger.info(`[ORCHESTRATOR] Indexing ${schemas} on lanes ${lanes.join(', ')} (concurrency ${concurrency})`);
}

/**
 * Starts the orchestrator when ORCHESTRATOR_ENABLED: its intake, for the Vespa workers of this process to hand jobs to,
 * and the workers of its lanes (see lanesOfThisProcess).
 */
export function startIndexingOrchestrator(): void {
  if (!config.vespa.orchestratorEnabled || orchestrator) {
    return;
  }
  const lanes = lanesOfThisProcess();
  if (lanes.length === 0 && !handsJobsOff()) {
    return;
  }
  // With client encryption on, every document carries ciphertext only the gateway can open: without its key, the
  // Vespa workers keep indexing as before.
  if (config.enc.apiClientEncryptionEnabled && !indexesBehindEncryption()) {
    logger.error('[ORCHESTRATOR] Not started: client encryption is on and VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set');
    return;
  }

  const deps = {
    fetchers: fetchers(),
    security: gatewaySealed(plainIndexSecurity(shapers())),
    vespa,
    onStatus,
    handlers: { [THREAD_SCHEMA]: syncThread },
    followUps: { [messageSchema]: messageFollowUps },
  };
  const options = {
    connection: redisConnection(),
    lanes,
    concurrency: laneConcurrency(),
    logError: logOrchestratorError,
    runJob: runJobInContext,
  };
  orchestrator = startOrchestrator(deps, options);
  logStarted(lanes);
}

/**
 * Serves searches on ORCHESTRATOR_SEARCH_PORT when ORCHESTRATOR_ENABLED: the backend API (ORCHESTRATOR_SEARCH_URL)
 * sends its Vespa searches here, and this process runs them on Vespa (through the transform-only gateway when
 * configured), so the API pods never reach Vespa.
 */
export function startOrchestratorSearch(): void {
  const port = config.vespa.orchestratorSearchPort;
  if (!config.vespa.orchestratorEnabled || !port || searchServer) {
    return;
  }
  const vespaSearch = new VespaClient(logger, { feedEndpoint: config.vespa.feedUrl, queryEndpoint: config.vespa.queryUrl });

  function search(request: object): Promise<unknown> {
    return vespaSearch.searchDirect(request, { privateQuery: true });
  }

  function logSearchError(message: string, error: unknown): void {
    logger.error(message, { error });
  }

  searchServer = startSearchServer({ port, token: config.vespa.orchestratorSearchToken, search, logError: logSearchError });
  logger.info(`[ORCHESTRATOR] Serving searches on port ${port}`);
}

function closeSearchServer(server: Server): Promise<void> {
  return new Promise<void>(resolve => {
    server.close(() => resolve());
  });
}

export async function stopIndexingOrchestrator(): Promise<void> {
  await orchestrator?.close();
  orchestrator = null;
  if (searchServer) {
    await closeSearchServer(searchServer);
  }
  searchServer = null;
}

/** Whether the Vespa worker hands this job to the orchestrator instead of mapping it itself. */
export function handledByOrchestrator(job: VespaJob): boolean {
  return orchestrator !== null && ORCHESTRATED_SCHEMAS.has(job.schema);
}

/**
 * Puts the worker's job on the orchestrator's lane, without its `data`: the orchestrator reads the row itself. A job
 * from one of the backend's backfill queues goes on a backfill lane.
 */
export async function handOffToOrchestrator(job: Bull.Job<VespaJob>): Promise<void> {
  if (!orchestrator) {
    throw new Error('The indexing orchestrator is not running');
  }
  const { schema, jobType, docId, workspaceId, orgId, app, fields, create, nameOnly } = job.data;
  const indexJob: IndexJob = {
    schema,
    jobType,
    docId,
    workspaceId: workspaceId ?? '',
    priority: job.opts.priority ?? DEFAULT_JOB_PRIORITY,
  };
  if (orgId) {
    indexJob.orgId = orgId;
  }
  if (app) {
    indexJob.app = app;
  }
  if (fields && fields.length > 0) {
    indexJob.fields = fields;
  }
  if (create) {
    indexJob.create = create;
  }
  if (nameOnly) {
    indexJob.nameOnly = nameOnly;
  }
  if (isBackfillQueue(job.queue.name)) {
    indexJob.backfill = true;
  }
  await orchestrator.intake.add(indexJob);
}
