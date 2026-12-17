import { logger } from '@/utils/logger';
import { etaDeadlineQueue } from '@/queues/etaDeadlineQueue';
import { checkEtaDeadlinesInEachWorkspace } from '@/bypassAcl/workerServices';

class EtaDeadlineWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await etaDeadlineQueue.initialize();

    const queue = etaDeadlineQueue.getQueue();

    queue.process('check-eta-deadlines', async () => {
      return this.processJob();
    });

    queue.on('failed', (job, err) => {
      logger.error(`[ETA-DEADLINE-WORKER] Job ${job.id} failed:`, err);
    });

    this.isInitialized = true;
    logger.info('[ETA-DEADLINE-WORKER] Started, ready to process jobs');
  }

  private async processJob(): Promise<void> {
    logger.info('[ETA-DEADLINE-WORKER] Processing ETA deadline check job');
    // One workspace at a time, each check inside that workspace's scope.
    await checkEtaDeadlinesInEachWorkspace();
    logger.info('[ETA-DEADLINE-WORKER] ETA deadline check completed');
  }

  async shutdown(): Promise<void> {
    await etaDeadlineQueue.close();
    this.isInitialized = false;
    logger.info('[ETA-DEADLINE-WORKER] Shut down');
  }
}

export const etaDeadlineWorker = new EtaDeadlineWorker();
