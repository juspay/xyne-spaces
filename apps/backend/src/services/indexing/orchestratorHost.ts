import type Bull from 'bull';
import {
  buildDocument,
  startOrchestrator,
  type Builder,
  type Fetcher,
  type IndexJob,
  type Lane,
  type Orchestrator,
  type OrchestratorOptions,
} from '@xyne/orchestrator';
import { config } from '@/config/env';
import { indexesBehindEncryption } from '@/services/encryption/transformForRecipient';
import { logger } from '@/utils/logger';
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
  type VespaSchema,
} from '@/vespa/src/types';
import type { VespaJob } from '@/zero/vespa-injection/core/types';
import { fetchMessage } from './fetchMessage';
import { fetchTicket } from './fetchTicket';
import { fetchChannel } from './fetchChannel';
import { fetchUser } from './fetchUser';
import { fetchApp, fetchCall, fetchEmail, fetchProject } from './plainSchemas';
import { messageFollowUps, syncThread, THREAD_SCHEMA } from './syncThread';
import { fetchFile } from './fetchFile';
import { indexDeleteSkipReason } from '@/bypassAcl/indexDeleteServices';
import { processIndexJobInWorkspace, setIndexJobStatusInWorkspace } from '@/bypassAcl/indexingOrchestratorServices';
import { documentBuildDeps } from './documentBuild';
import vespaClient from '@/vespa/client';
import { runWithJobScope } from '@/services/scopeContext';
import { scopeTokenParent } from '@/services/encryption/scopeToken';
import { childScopeToken } from '@/queues/jobScopeHooks';
import { queueDefOf } from '@/queues/registry';
import { buildInOrchestrator, buildsInOrchestrator, orchestratorWrites } from './orchestratorClient';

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

/**
 * ORCHESTRATOR_CONCURRENCY as the package takes it: one number for every lane, or per lane. Default 1; when documents
 * are built by the orchestrator, each lane's push window (ORCHESTRATOR_FILE_PUSH_WINDOW for the file lanes,
 * ORCHESTRATOR_PUSH_WINDOW for the others).
 */
function laneConcurrency(): number | Partial<Record<Lane, number>> | undefined {
  const raw = config.vespa.orchestratorConcurrency;
  if (!raw) {
    // Pushing to the orchestrator, a lane keeps its push window full.
    if (!buildsInOrchestrator()) {
      return undefined;
    }
    const normal = config.vespa.orchestratorPushWindow;
    const files = config.vespa.orchestratorFilePushWindow;
    return { live: normal, backfill: normal, 'live-files': files, 'backfill-files': files };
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
 * Where a fetched row is built into its document (shaped, protected, written): by the orchestrator in the indexing
 * network when ORCHESTRATOR_URL is set, else here.
 */
function builder(): Builder {
  if (buildsInOrchestrator()) {
    return buildInOrchestrator;
  }
  const deps = documentBuildDeps(vespaClient.crudService);
  return (job, row) => buildDocument(job, row, deps);
}

async function removeFromVespa(job: IndexJob): Promise<void> {
  const skipReason = await indexDeleteSkipReason(job);
  if (skipReason) {
    logger.warn(`[ORCHESTRATOR] Skipping delete: ${skipReason}`);
    return;
  }
  await orchestratorWrites.delete(job.docId, job.schema as VespaSchema, job.workspaceId);
}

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
  const concurrency = config.vespa.orchestratorConcurrency ?? JSON.stringify(laneConcurrency() ?? 1);
  const target = buildsInOrchestrator()
    ? `built by the orchestrator (windows: ${config.vespa.orchestratorPushWindow} normal, ${config.vespa.orchestratorFilePushWindow} files)`
    : 'built here';
  logger.info(`[ORCHESTRATOR] Indexing ${schemas} on lanes ${lanes.join(', ')} (concurrency ${concurrency}), ${target}`);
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
  // Vespa workers keep indexing as before. Documents built by the orchestrator are sealed there, with its key.
  if (config.enc.enableDbEncryption && !buildsInOrchestrator() && !indexesBehindEncryption()) {
    logger.error('[ORCHESTRATOR] Not started: client encryption is on and VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set');
    return;
  }

  const deps = {
    fetchers: fetchers(),
    build: builder(),
    remove: removeFromVespa,
    onStatus: setIndexJobStatusInWorkspace,
    handlers: { [THREAD_SCHEMA]: syncThread },
    followUps: { [messageSchema]: messageFollowUps },
  };
  const options = {
    connection: redisConnection(),
    lanes,
    concurrency: laneConcurrency(),
    logError: logOrchestratorError,
    // Each job runs in its own workspace, as the Vespa worker's jobs do (processVespaJobInWorkspace): the same
    // pipeline as `run`, with its reads scoped.
    // It also runs with the scope token it was queued with, so its calls to other services carry it.
    runJob: ((_run: () => Promise<unknown>, job: IndexJob) =>
      runWithJobScope({ token: job.scope, queue: 'orchestrator-lane', parent: (job.scope && scopeTokenParent(job.scope)) || undefined }, () =>
        processIndexJobInWorkspace(job, deps))) as OrchestratorOptions['runJob'],
  };
  orchestrator = startOrchestrator(deps, options);
  logStarted(lanes);
}

export async function stopIndexingOrchestrator(): Promise<void> {
  await orchestrator?.close();
  orchestrator = null;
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
  // The lanes are queues of their own: the job carries a token for the record it indexes, the parent the Vespa
  // queue names for it (the Vespa job's own token when it is for that record, else one signed or derived for it).
  const def = queueDefOf(job.queue.name);
  if (def?.token === 'perParent') {
    indexJob.scope = await childScopeToken('orchestrator-lane', def.parentOf(job.data));
  }
  await orchestrator.intake.add(indexJob);
}
