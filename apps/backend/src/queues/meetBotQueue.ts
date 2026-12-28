import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { addJobInWorkspace } from '@/bypassAcl/jobFanOutServices';
import { runMeetBotJobInWorkspace } from '@/bypassAcl/queueServices';
import { meetBotService, type MeetBotJob } from '@/services/meetBotService';

const TAG = '[MEET-BOT]';
/** The minute's pass (repeatable, every workspace): it only queues one job per Call. */
const PASS_QUEUE_NAME = 'meet-bot';
const PASS_JOB = 'meet-bot';
/** One Call's work (auto-join, or finishing a lost or closed carrier), for that Call. */
const CALL_QUEUE_NAME = 'meet-bot-call';
const CALL_JOB = 'meet-bot-call';
const EVERY_MINUTE = '* * * * *';

/**
 * Once a minute: sends Xyne Automatic to opted-in people's Google Meets about to start,
 * and ends sessions the bot lost (see meetBotService). The pass is a repeatable Bull job
 * run by the API (however many pods run, each minute's pass runs once): it reads which
 * Calls need work and queues one job per Call, from the Call's workspace. The worker runs
 * those jobs.
 */
class MeetBotQueue {
  private passQueue: Bull.Queue<Record<string, never>> | null = null;
  private callQueue: Bull.Queue<MeetBotJob> | null = null;

  private ensureCallQueue(): Bull.Queue<MeetBotJob> {
    if (this.callQueue) return this.callQueue;
    this.callQueue = new Bull<MeetBotJob>(CALL_QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      // A failed job is not retried: the next minute's pass queues it again.
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
    });
    this.callQueue.on('failed', (job, error) => logger.error(`${TAG} job ${job.id} failed:`, error));
    this.callQueue.on('error', (error) => logger.error(`${TAG} call queue error:`, error));
    return this.callQueue;
  }

  /** The pass: run by the API. */
  async initialize(): Promise<void> {
    if (this.passQueue) return;
    try {
      this.passQueue = new Bull<Record<string, never>>(PASS_QUEUE_NAME, {
        redis: { ...redisService.getRedisConfig(), lazyConnect: false },
        // A failed pass is not retried: the next minute's pass covers it.
        defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      });
      const callQueue = this.ensureCallQueue();

      this.passQueue.process(PASS_JOB, async () => {
        const jobs = await meetBotService.planPass();
        const minute = Math.floor(Date.now() / 60_000);
        for (const job of jobs) {
          // One job per Call and action per minute, however many passes fire in it.
          await addJobInWorkspace(callQueue, 'meet-bot-queue', job.workspaceId, 'meet bot pass', {
            name: CALL_JOB,
            data: job,
            opts: { jobId: `meet-bot-${job.action}-${job.callId}-${minute}` },
          }).catch((error) => logger.error(`${TAG} queueing a job failed`, { callId: job.callId, action: job.action, error }));
        }
      });
      this.passQueue.on('failed', (job, error) => logger.error(`${TAG} pass ${job.id} failed:`, error));
      this.passQueue.on('error', (error) => logger.error(`${TAG} queue error:`, error));

      // Replace any earlier schedule so a changed cron takes effect.
      for (const job of await this.passQueue.getRepeatableJobs()) {
        await this.passQueue.removeRepeatableByKey(job.key);
      }
      await this.passQueue.add(PASS_JOB, {}, { repeat: { cron: EVERY_MINUTE }, jobId: `${PASS_JOB}-repeatable` });
      logger.info(`${TAG} pass initialized (every minute)`);
    } catch (error) {
      logger.error(`${TAG} failed to initialize the pass:`, error);
      this.passQueue = null;
    }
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
    await this.passQueue?.close();
    this.passQueue = null;
    await this.callQueue?.close();
    this.callQueue = null;
  }
}

export const meetBotQueue = new MeetBotQueue();
