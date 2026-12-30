import Bull from 'bull';
import { logger } from '@/utils/logger';
import {
  listDlpMissedEdits,
  listDlpStatesToRetry,
  listDlpWorkspaceIds,
  listUnscannedDlpRows,
  markDlpPending,
  setDlpFieldState,
} from '@/bypassAcl/dlpServices';
import { DLP_BACKFILL_JOB, DLP_SCAN_JOB, DLP_SWEEP_JOB, dlpScanQueue, type DlpBackfillStepJob, type DlpQueueJob } from '@/queues/dlpScanQueue';
import { markBackfillFailed, runBackfillStep } from '@/services/dlp/backfill';
import { dlpConfigured, dlpModeOf } from '@/services/dlp/dlpConfig';
import { dlpMetrics } from '@/services/dlp/dlpMetrics';
import { markScanFailed, scanEntity } from '@/services/dlp/orchestrator';
import { revokeGrantsOfInactiveUsers } from '@/services/dlp/grantRevocation';
import { DLP_ENTITY_TYPES, DlpScanStatus, type DlpEntityType, type DlpScanJob } from '@/services/dlp/types';

const CONCURRENCY = 10;
const SWEEP_EVERY_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * The DLP worker: scans saved rows for PII and writes tokens back (services/dlp/orchestrator),
 * and every 5 minutes sweeps for rows that were missed, failed or got stuck. It logs entity ids,
 * counts and error codes only, never content or a token.
 */
export class DlpScanWorker {
  private isInitialized = false;

  /** `sweep: false` starts only the scan processor (local checks and tests). */
  async start(options: { sweep?: boolean } = {}): Promise<void> {
    if (this.isInitialized) {
      return;
    }
    if (!dlpConfigured()) {
      logger.warn('[DLP-WORKER] ENABLE_DLP_WORKER is set but encryption is off, and DLP needs it; not starting');
      return;
    }
    await dlpScanQueue.initialize();
    const queue = dlpScanQueue.getQueue();

    queue.process(DLP_SCAN_JOB, CONCURRENCY, async (job: Bull.Job<DlpQueueJob>) => this.scan(job.data as DlpScanJob));
    queue.process(DLP_SWEEP_JOB, 1, async (job: Bull.Job<DlpQueueJob>) => this.sweep(new Date(job.timestamp || Date.now())));
    // One page of a backfill run started from /admin/dlp-backfill; it queues scan jobs and its own next step.
    queue.process(DLP_BACKFILL_JOB, 1, async (job: Bull.Job<DlpQueueJob>) => runBackfillStep(job.data as DlpBackfillStepJob));

    queue.on('failed', (job, err) => {
      if (job.name === DLP_BACKFILL_JOB) {
        const step = job.data as DlpBackfillStepJob;
        const final = job.attemptsMade >= (job.opts.attempts ?? 1);
        logger.warn('[DLP-WORKER] backfill step failed', { workspaceId: step.workspaceId, runId: step.runId, attempt: job.attemptsMade, final, error: err.name });
        if (final) {
          markBackfillFailed(step).catch(error => logger.error('[DLP-WORKER] could not mark a backfill as failed', { error: (error as Error).name }));
        }
        return;
      }
      if (job.name !== DLP_SCAN_JOB) {
        logger.error('[DLP-WORKER] sweep failed', { error: err.name });
        return;
      }
      const data = job.data as DlpScanJob;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      logger.warn('[DLP-WORKER] scan attempt failed', {
        entityType: data.entityType,
        entityId: data.entityId,
        workspaceId: data.workspaceId,
        attempt: job.attemptsMade,
        final,
        error: (err as { code?: string }).code ?? err.name,
      });
      if (final) {
        markScanFailed(data, err).catch(error => logger.error('[DLP-WORKER] could not record a failed scan', { error: (error as Error).name }));
      }
    });
    queue.on('stalled', job => logger.warn(`[DLP-WORKER] job ${job.id} stalled; Bull retries it`));

    if (options.sweep !== false) {
      await dlpScanQueue.scheduleSweep();
    }
    this.isInitialized = true;
    logger.info('[DLP-WORKER] Started');
  }

  private async scan(job: DlpScanJob): Promise<void> {
    dlpMetrics.scanLag(job.entityType, Date.now() - job.enqueuedAt);
    const status = await scanEntity(job, job.reason, job.enqueuedAt);
    logger.debug('[DLP-WORKER] scanned', { entityType: job.entityType, entityId: job.entityId, reason: job.reason, status });
  }

  /** Enqueues only. It never reads content. */
  private async sweep(now: Date): Promise<void> {
    // The message pick and the inactive-user grant check run once an hour, not every 5 minutes.
    const hourly = now.getTime() % HOUR_MS < SWEEP_EVERY_MS;
    let enqueued = 0;
    for (const workspaceId of await listDlpWorkspaceIds()) {
      try {
        if ((await dlpModeOf(workspaceId)) === 'off') {
          continue;
        }
        const add = async (entityType: DlpEntityType, entityId: string): Promise<void> => {
          await dlpScanQueue.add({ entityType, entityId, workspaceId }, 'sweep');
          enqueued += 1;
        };
        // 1. Rows with no state: written past the write hooks. Read on from the saved cursor.
        for (const entityType of DLP_ENTITY_TYPES) {
          const unscanned = await listUnscannedDlpRows(entityType, workspaceId, now);
          // On record first, so a job lost from here on is picked up again by age.
          await markDlpPending(unscanned.map(entityId => ({ entityType, entityId, workspaceId })));
          for (const entityId of unscanned) {
            await add(entityType, entityId);
          }
        }
        // 2. Failed rows whose retry time has come, PENDING rows whose job did not run, rows stuck in SCANNING.
        const { failed, stuck } = await listDlpStatesToRetry(workspaceId, now);
        for (const row of [...failed, ...stuck]) {
          await setDlpFieldState({ ...row, workspaceId }, { status: DlpScanStatus.PENDING });
          await add(row.entityType, row.entityId);
        }
        // 3. Edits that did not enqueue.
        for (const row of await listDlpMissedEdits(workspaceId, hourly, now)) {
          await add(row.entityType, row.entityId);
        }
        // 4. Safety net for grant revocation: a removal path added later without the call.
        if (hourly) {
          await revokeGrantsOfInactiveUsers(workspaceId);
        }
      } catch (error) {
        logger.error('[DLP-WORKER] sweep failed for a workspace', { workspaceId, error: error instanceof Error ? error.name : 'unknown' });
      }
    }
    logger.info('[DLP-WORKER] sweep done', { enqueued, hourly });
  }

  async shutdown(): Promise<void> {
    await dlpScanQueue.close();
    this.isInitialized = false;
    logger.info('[DLP-WORKER] Shut down');
  }
}

export const dlpScanWorker = new DlpScanWorker();
