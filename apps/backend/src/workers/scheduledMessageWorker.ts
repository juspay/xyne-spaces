import Bull from 'bull';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { sendScheduledMessageInWorkspace } from '@/bypassAcl/workerServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import {
  scheduledMessageQueue,
  type ScheduledMessageJobData,
} from '@/queues/scheduledMessageQueue';

class ScheduledMessageWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await scheduledMessageQueue.initialize();

    const queue = scheduledMessageQueue.getQueue();

    queue.process('send-scheduled-message', async (job: Bull.Job<ScheduledMessageJobData>) => {
      // Runs in the scheduled message's own workspace. A row that is gone is skipped, as before.
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'scheduledMessage', { id: job.data.messageId }).catch(() => null);
      if (!workspaceId) {
        logger.info(`[SCHEDULED-MESSAGE-WORKER] Message ${job.data.messageId} not found — skipping`);
        return;
      }
      return sendScheduledMessageInWorkspace(workspaceId, job.data, job.id);
    });

    queue.on('failed', (job, err) => {
      logger.error(
        `[SCHEDULED-MESSAGE-WORKER] Job ${job.id} failed — message ${job.data.messageId}:`,
        err,
      );
    });

    this.isInitialized = true;
    logger.info('[SCHEDULED-MESSAGE-WORKER] Started, ready to process jobs');
  }

  async shutdown(): Promise<void> {
    await scheduledMessageQueue.close();
    this.isInitialized = false;
    logger.info('[SCHEDULED-MESSAGE-WORKER] Shut down');
  }
}

export const scheduledMessageWorker = new ScheduledMessageWorker();
