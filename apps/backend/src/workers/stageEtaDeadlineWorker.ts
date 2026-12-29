import { logger } from '@/utils/logger';
import { stageEtaDeadlineQueue } from '@/queues/stageEtaDeadlineQueue';
import { syncStageEtaDeadlinesInEachWorkspace } from '@/bypassAcl/workerServices';

class StageEtaDeadlineWorker {
  private isInitialized = false;
  private isProcessing = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await stageEtaDeadlineQueue.initialize();

    const queue = stageEtaDeadlineQueue.getQueue();

    queue.process('check-stage-eta-deadlines', async () => {
      if (this.isProcessing) {
        logger.warn(
          '[STAGE-ETA-DEADLINE-WORKER] Skipping job: previous job still in progress',
        );
        return;
      }
      return this.processJob();
    });

    queue.on('failed', (job, err) => {
      logger.error(
        `[STAGE-ETA-DEADLINE-WORKER] Job ${job.id} failed:`,
        err,
      );
    });

    this.isInitialized = true;
    logger.info('[STAGE-ETA-DEADLINE-WORKER] Started, ready to process jobs');
  }

  private async processJob(): Promise<void> {
    this.isProcessing = true;
    try {
      logger.info(
        '[STAGE-ETA-DEADLINE-WORKER] Processing stage ETA deadline check job',
      );
      const now = new Date();
      // Two independent passes over the same hourly tick, split by which side of `now`
      // the active visit's deadline falls on: already-breached visits drive the
      // denormalized `isStageOverdue` flag, not-yet-breached ones drive planning-risk
      // reconciliation.
      // One workspace at a time, both passes inside that workspace's scope.
      await syncStageEtaDeadlinesInEachWorkspace(now);
      logger.info('[STAGE-ETA-DEADLINE-WORKER] Stage ETA deadline check completed');
    } catch (error) {
      logger.error('[STAGE-ETA-DEADLINE-WORKER] Error checking stage ETA deadlines:', error);
      throw error;
    } finally {
      this.isProcessing = false;
    }
  }

  async shutdown(): Promise<void> {
    await stageEtaDeadlineQueue.close();
    this.isInitialized = false;
    logger.info('[STAGE-ETA-DEADLINE-WORKER] Shut down');
  }
}

export const stageEtaDeadlineWorker = new StageEtaDeadlineWorker();
