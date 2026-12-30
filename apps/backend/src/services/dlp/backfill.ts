// The DLP backfill (DLP spec section 6.8): queues a scan for rows written before a workspace
// turned DLP on, and scans rows again after the detection rules change. Started and watched
// through /admin/dlp-backfill (api/admin/dlp-backfill.controller.ts).
//
// It only reads row ids and adds jobs to the dlp-scan queue; the DLP worker does the scans. A
// workspace is too large for one request, so a run is a chain of small steps on that same queue:
// each step walks one page of one table, queues its rows, records how far it got, and adds the
// next step. The run's whole state is one Redis record, so a worker restart continues where the
// last finished step left off, and a step that belongs to a replaced run stops by itself.
// Rows that already have a scan state are skipped, so starting over is always safe.
import { randomUUID } from 'crypto';
import { dlpStatusCountsByEntity, listDlpRowsToScan, markDlpPending } from '@/bypassAcl/dlpServices';
import { dlpScanQueue, type DlpBackfillStepJob } from '@/queues/dlpScanQueue';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { dlpModeOf } from './dlpConfig';
import { DLP_ENTITY_TYPES, DlpScanStatus, type DlpEntityType, type DlpMode, type DlpScanReason } from './types';

const TAG = '[dlp-backfill]';
/** Rows read per step. */
const PAGE_SIZE = 1000;
/** Scan jobs added per second, averaged over a step: the next step waits this long per row queued. */
const JOBS_PER_SECOND = 20;
/** With more jobs than this waiting, a step queues nothing and tries again later. */
const MAX_WAITING = 5000;
const WAIT_FOR_ROOM_MS = 30_000;
/** A run with no progress for this long is taken as stopped: a new one may start. */
const STALE_AFTER_MS = 15 * 60 * 1000;
const RECORD_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface DlpBackfillRun {
  runId: string;
  state: 'running' | 'done' | 'failed';
  dryRun: boolean;
  entityTypes: DlpEntityType[];
  /** The entity type being walked; null when the run is over. */
  current: DlpEntityType | null;
  /** Where the next page of `current` starts. Not part of the API answer. */
  after: { createdAt: string; id: string } | null;
  from: string;
  to: string;
  rescanBefore: string | null;
  picked: Record<string, number>;
  startedBy: string;
  startedAt: string;
  updatedAt: string;
}

export interface DlpBackfillRequest {
  dryRun: boolean;
  entityType?: DlpEntityType;
  from?: string;
  to?: string;
  rescanBefore?: string;
  restart: boolean;
}

export class DlpBackfillError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const recordKey = (workspaceId: string): string => `dlp:backfill:${workspaceId}`;

async function loadRun(workspaceId: string): Promise<DlpBackfillRun | null> {
  const raw = await redisService.get(recordKey(workspaceId));
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as DlpBackfillRun;
  } catch {
    return null;
  }
}

async function saveRun(workspaceId: string, run: DlpBackfillRun): Promise<void> {
  await redisService.set(recordKey(workspaceId), JSON.stringify({ ...run, updatedAt: new Date().toISOString() }), RECORD_TTL_SECONDS);
}

/** A run that is still making progress. */
export const isLiveRun = (run: DlpBackfillRun | null, now = Date.now()): boolean =>
  run !== null && run.state === 'running' && now - Date.parse(run.updatedAt) < STALE_AFTER_MS;

/** The record of a new run, before its first step. Throws DlpBackfillError on a bad range. */
export function newRun(request: DlpBackfillRequest, startedBy: string, now = new Date()): DlpBackfillRun {
  const from = request.from ? new Date(request.from) : new Date(0);
  const to = request.to ? new Date(request.to) : now;
  if (!(from < to)) {
    throw new DlpBackfillError(400, 'INVALID_RANGE', '`from` must be before `to`');
  }
  const entityTypes = request.entityType ? [request.entityType] : [...DLP_ENTITY_TYPES];
  return {
    runId: randomUUID(),
    state: 'running',
    dryRun: request.dryRun,
    entityTypes,
    current: entityTypes[0] ?? null,
    after: null,
    from: from.toISOString(),
    to: to.toISOString(),
    rescanBefore: request.rescanBefore ? new Date(request.rescanBefore).toISOString() : null,
    picked: Object.fromEntries(entityTypes.map(type => [type, 0])),
    startedBy,
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

/**
 * The run after one page: the same table from the page's cursor, or the next table, or done.
 * Pure, so the walk can be tested without a queue or a database.
 */
export function afterPage(run: DlpBackfillRun, pickedInPage: number, cursor: { createdAt: string; id: string } | null): DlpBackfillRun {
  const current = run.current as DlpEntityType;
  const picked = { ...run.picked, [current]: (run.picked[current] ?? 0) + pickedInPage };
  if (cursor) {
    return { ...run, picked, after: cursor };
  }
  const next = run.entityTypes[run.entityTypes.indexOf(current) + 1] ?? null;
  return { ...run, picked, after: null, current: next, state: next ? 'running' : 'done' };
}

/** Starts a run for the workspace and queues its first step. */
export async function startBackfill(workspaceId: string, startedBy: string, request: DlpBackfillRequest): Promise<{ run: DlpBackfillRun; mode: DlpMode }> {
  const mode = await dlpModeOf(workspaceId);
  if (mode === 'off') {
    throw new DlpBackfillError(409, 'DLP_OFF', 'dlp.mode is off for this workspace: set it to audit or enforce first');
  }
  if (!dlpScanQueue.isReady) {
    throw new DlpBackfillError(503, 'QUEUE_UNAVAILABLE', 'The scan queue is not available');
  }
  const existing = await loadRun(workspaceId);
  if (isLiveRun(existing) && !request.restart) {
    throw new DlpBackfillError(409, 'ALREADY_RUNNING', 'A backfill is running for this workspace; pass restart to replace it');
  }
  const run = newRun(request, startedBy);
  await saveRun(workspaceId, run);
  await dlpScanQueue.addBackfillStep({ workspaceId, runId: run.runId });
  logger.info(`${TAG} started`, { workspaceId, runId: run.runId, dryRun: run.dryRun, entityTypes: run.entityTypes, mode, startedBy });
  return { run, mode };
}

/** The workspace's last run and where its rows stand now. */
export async function backfillStatus(workspaceId: string): Promise<{
  mode: DlpMode;
  run: DlpBackfillRun | null;
  states: Record<string, Record<string, number>>;
  failed: number;
}> {
  const [mode, run, counts] = await Promise.all([dlpModeOf(workspaceId), loadRun(workspaceId), dlpStatusCountsByEntity(workspaceId)]);
  const states: Record<string, Record<string, number>> = {};
  let failed = 0;
  for (const { entityType, status, count } of counts) {
    (states[entityType] ??= {})[status] = count;
    if (status === DlpScanStatus.FAILED) {
      failed += count;
    }
  }
  return { mode, run, states, failed };
}

/**
 * One step of a run, on the DLP worker: one page of the current table. Stops quietly when the
 * run was replaced or is over. Throws on a failure the queue should retry; the position is saved
 * only after a page is fully queued, and queuing a row twice is harmless (same job id).
 */
export async function runBackfillStep(job: DlpBackfillStepJob): Promise<void> {
  const { workspaceId, runId } = job;
  const run = await loadRun(workspaceId);
  if (!run || run.runId !== runId || run.state !== 'running' || !run.current) {
    return;
  }
  if ((await dlpModeOf(workspaceId)) === 'off') {
    await saveRun(workspaceId, { ...run, state: 'failed', current: null });
    logger.warn(`${TAG} stopped: dlp.mode was turned off`, { workspaceId, runId });
    return;
  }
  if (!run.dryRun && (await dlpScanQueue.waitingCount()) > MAX_WAITING) {
    await saveRun(workspaceId, run); // still alive, only waiting for room
    await dlpScanQueue.addBackfillStep(job, WAIT_FOR_ROOM_MS);
    return;
  }

  const entityType = run.current;
  const page = await listDlpRowsToScan(entityType, workspaceId, {
    from: new Date(run.from),
    to: new Date(run.to),
    after: run.after,
    pageSize: PAGE_SIZE,
    ...(run.rescanBefore && { rescanBefore: new Date(run.rescanBefore) }),
  });
  if (!run.dryRun) {
    const reason: DlpScanReason = run.rescanBefore ? 'backfill-rescan' : 'backfill';
    // On record first, like a live write: a job lost from here on is picked up again by age.
    await markDlpPending(page.ids.map(entityId => ({ entityType, entityId, workspaceId })));
    for (const entityId of page.ids) {
      await dlpScanQueue.add({ entityType, entityId, workspaceId }, reason);
    }
  }

  const next = afterPage(run, page.ids.length, page.cursor);
  await saveRun(workspaceId, next);
  if (next.state === 'running') {
    const pause = run.dryRun ? 0 : Math.ceil((page.ids.length / JOBS_PER_SECOND) * 1000);
    await dlpScanQueue.addBackfillStep(job, pause);
  } else {
    logger.info(`${TAG} finished`, { workspaceId, runId, dryRun: run.dryRun, picked: next.picked });
  }
}

/** A step ran out of retries: the run is marked failed so a new one can be started. */
export async function markBackfillFailed(job: DlpBackfillStepJob): Promise<void> {
  const run = await loadRun(job.workspaceId);
  if (run && run.runId === job.runId && run.state === 'running') {
    await saveRun(job.workspaceId, { ...run, state: 'failed' });
  }
}
