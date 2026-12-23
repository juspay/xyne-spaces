import Bull from 'bull';
import { logger } from '@/utils/logger';
import { autoDraftQueue, type AutoDraftJobData } from '@/queues/autoDraftQueue';
import { db } from '@/database/client';
import { retriggerAutoDraft } from '@/bypassAcl/emailFetchServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

class AutoDraftWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await autoDraftQueue.initialize();

    const queue = autoDraftQueue.getQueue();

    queue.process('draft', 5, async (job: Bull.Job<AutoDraftJobData>) => {
      return this.processJob(job);
    });

    queue.on('failed', (job, err) => {
      logger.error(
        `[AUTO-DRAFT-WORKER] Job ${job.id} permanently failed — ticket ${job.data.ticketId}:`,
        err,
      );
    });

    this.isInitialized = true;
    logger.info('[AUTO-DRAFT-WORKER] Started, ready to process jobs');
  }

  private async processJob(job: Bull.Job<AutoDraftJobData>): Promise<void> {
    const { ticketId, channelId } = job.data;
    logger.info(`[AUTO-DRAFT-WORKER] Processing job ${job.id} — ticket ${ticketId}`);

    // Background job → no HTTP tenant scope. Open one from the channel's
    // workspace so every Prisma write in the draft flow gets workspaceId stamped.
    const workspaceId = await resolveWorkspaceIdFromModel(db, 'channel', { id: channelId }).catch(() => null);
    if (!workspaceId) {
      logger.error('[AUTO-DRAFT-WORKER] Channel not found or has no workspaceId', { channelId, ticketId });
      throw new Error(`AutoDraftWorker: channel ${channelId} not found or has no workspaceId`);
    }

    const dispatched = await retriggerAutoDraft(workspaceId, ticketId, channelId);

    if (dispatched) {
      logger.info(`[AUTO-DRAFT-WORKER] Draft triggered for ticket ${ticketId}`);
    } else {
      logger.info(`[AUTO-DRAFT-WORKER] Draft skipped for ticket ${ticketId} — ticket/email not found, or ticket not in channel ${channelId}`);
    }
  }

  async shutdown(): Promise<void> {
    await autoDraftQueue.close();
    this.isInitialized = false;
    logger.info('[AUTO-DRAFT-WORKER] Shut down');
  }
}

export const autoDraftWorker = new AutoDraftWorker();
