import Bull from 'bull';
import { logger } from '@/utils/logger';
import '@/integrations';
import {
  emailFetchQueue,
  type EmailFetchJobData,
  type SocialMediaFetchJobData,
  type EmailFetchQueueJobData,
  type CursorCatchupJobData,
} from '@/queues/emailFetchQueue';
import {
  notifyEmailFetchFailure,
  notifySocialMediaFetchFailure,
  runCursorCatchupJob,
  runEmailFetchJob,
  runSocialMediaFetchJob,
} from '@/bypassAcl/workerServices';

class EmailFetchWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await emailFetchQueue.initialize();

    const queue = emailFetchQueue.getQueue();

    queue.process('refetch', 1, async (job) => {
      return runEmailFetchJob(job as Bull.Job<EmailFetchJobData>);
    });
    queue.process('social-media-refetch', 1, async (job) => {
      return runSocialMediaFetchJob(job as Bull.Job<SocialMediaFetchJobData>);
    });

    queue.process('cursor-catchup', 1, async (job: Bull.Job<EmailFetchQueueJobData>) => {
      return runCursorCatchupJob(job as Bull.Job<CursorCatchupJobData>);
    });

    // Call pulls sleep 31s between Ozonetel requests; a separate job name keeps them from queueing behind email refetches.
    queue.process('ozonetel-refetch', 1, async (job) => {
      return runEmailFetchJob(job as Bull.Job<EmailFetchJobData>);
    });

    queue.on('failed', (job, err) => {
      const source = 'sourceId' in job.data ? job.data.sourceId : job.data.sourceIds.join(',');
      logger.error(
        `[EMAIL-FETCH-WORKER] Job ${job.id} (${job.name}) failed — source ${source}:`,
        err,
      );

      if ('sourceIds' in job.data) {
        void notifySocialMediaFetchFailure(job.data, err);
      } else if (job.name === 'refetch' || job.name === 'ozonetel-refetch') {
        void notifyEmailFetchFailure(job.data as EmailFetchJobData, err);
      }
    });

    this.isInitialized = true;
    logger.info('[EMAIL-FETCH-WORKER] Started, ready to process jobs');
  }

  async shutdown(): Promise<void> {
    await emailFetchQueue.close();
    this.isInitialized = false;
    logger.info('[EMAIL-FETCH-WORKER] Shut down');
  }
}

export const emailFetchWorker = new EmailFetchWorker();
