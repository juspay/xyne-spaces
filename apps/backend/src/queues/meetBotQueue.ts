import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { runMeetBotJobInWorkspace } from '@/bypassAcl/queueServices';
import type { MeetBotJob } from '@/services/meetBotService';

const TAG = '[MEET-BOT]';
/** One Call's work (auto-join, or finishing a lost or closed carrier), for that Call. */
const CALL_QUEUE_NAME = 'meet-bot-call';
const CALL_JOB = 'meet-bot-call';

/**
 * The Meet bot's per-Call jobs (see meetBotService): sending Xyne Automatic to an opted-in
 * person's Google Meet about to start, and ending a session the bot lost. The worker runs them.
 */
class MeetBotQueue {
  private callQueue: Bull.Queue<MeetBotJob> | null = null;

  private ensureCallQueue(): Bull.Queue<MeetBotJob> {
    if (this.callQueue) return this.callQueue;
    this.callQueue = new Bull<MeetBotJob>(CALL_QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
    });
    this.callQueue.on('failed', (job, error) => logger.error(`${TAG} job ${job.id} failed:`, error));
    this.callQueue.on('error', (error) => logger.error(`${TAG} call queue error:`, error));
    return this.callQueue;
  }

  /** The per-Call jobs: run by the worker. */
  startProcessing(): void {
    const callQueue = this.ensureCallQueue();
    void callQueue.process(CALL_JOB, async (job) => {
      await runMeetBotJobInWorkspace(job.data);
    });
    logger.info(`${TAG} call worker started`);
  }

  async close(): Promise<void> {
    await this.callQueue?.close();
    this.callQueue = null;
  }
}

export const meetBotQueue = new MeetBotQueue();
