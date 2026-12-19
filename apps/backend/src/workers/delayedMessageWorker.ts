import Bull from 'bull';
import { logger } from '@/utils/logger';
import { DatabaseClient } from '@/database/client';
import type { DelayedMessageJobData } from '@/queues/delayedMessageQueue';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import {
  closeDelayedMessageQueue,
  getDelayedMessageQueue,
  processDelayedMessageJobInWorkspace,
  reenqueuePendingDelayedMessagesInEachWorkspace,
} from '@/bypassAcl/workerServices';

class DelayedMessageWorker {
  private isProcessorRegistered = false;
  private isInitialized = false;

  private async getQueue(): Promise<Bull.Queue<DelayedMessageJobData>> {
    return getDelayedMessageQueue();
  }

  async start(): Promise<void> {
    if (this.isInitialized) return;

    const queue = await this.getQueue();

    if (!this.isProcessorRegistered) {
      // Process up to 5 jobs concurrently
      queue.process(5, async (job) => {
        return this.processJob(job);
      });
      this.isProcessorRegistered = true;
    }

    this.isInitialized = true;
    logger.info('[DelayedMessageWorker] Started');
  }

  async shutdown(): Promise<void> {
    await closeDelayedMessageQueue();
    this.isProcessorRegistered = false;
    this.isInitialized = false;
    logger.info('[DelayedMessageWorker] Shut down');
  }

  /** Startup sweep: one workspace at a time, each inside that workspace's scope. */
  async reenqueuePendingMessages(): Promise<void> {
    await reenqueuePendingDelayedMessagesInEachWorkspace();
  }

  /** Runs the job in the delayed message's own workspace; one that is gone is skipped. */
  private async processJob(job: Bull.Job<DelayedMessageJobData>): Promise<void> {
    const { delayedMessageId } = job.data;
    const workspaceId = await resolveWorkspaceIdFromModel(
      DatabaseClient.getInstance(),
      'delayedMessage',
      { id: delayedMessageId },
    ).catch(() => null);
    if (!workspaceId) {
      logger.warn(`[DelayedMessageWorker] delayedMessageId=${delayedMessageId} not found, skipping`);
      return;
    }
    await processDelayedMessageJobInWorkspace(workspaceId, job.data, job.id, job.attemptsMade, job.opts.attempts);
  }
}

export const delayedMessageWorker = new DelayedMessageWorker();
