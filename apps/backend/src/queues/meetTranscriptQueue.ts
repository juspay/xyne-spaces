import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { addJobInWorkspace } from '@/bypassAcl/jobFanOutServices';
import { meetTranscriptService, type MeetTranscriptJob } from '@/services/meetTranscriptService';

const TAG = '[MEET-TRANSCRIPT]';
/** The minute's pass (repeatable, every workspace): it only queues one job per meeting. */
const PASS_QUEUE_NAME = 'meet-transcript';
const PASS_JOB = 'meet-transcript';
/** One meeting's work (turn transcription on, capture a sitting, save the transcript), for its Call. */
const CALL_QUEUE_NAME = 'meet-transcript-call';
const CALL_JOB = 'meet-transcript-call';
const EVERY_MINUTE = '* * * * *';

/**
 * Once a minute: turns Google Meet's transcription on for opted-in organisers'
 * upcoming meetings and saves the transcripts of the ones that ended (see
 * meetTranscriptService). The pass is a repeatable Bull job run by the API (however many
 * pods run, each minute's pass runs once): it reads which meetings need work and queues
 * one job per meeting, from the meeting's workspace. The worker runs those jobs.
 */
class MeetTranscriptQueue {
  private passQueue: Bull.Queue<Record<string, never>> | null = null;
  private callQueue: Bull.Queue<MeetTranscriptJob> | null = null;

  private ensureCallQueue(): Bull.Queue<MeetTranscriptJob> {
    if (this.callQueue) return this.callQueue;
    this.callQueue = new Bull<MeetTranscriptJob>(CALL_QUEUE_NAME, {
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
        const jobs = await meetTranscriptService.planPass();
        const minute = Math.floor(Date.now() / 60_000);
        for (const job of jobs) {
          // One job per meeting and action per minute, however many passes fire in it.
          await addJobInWorkspace(callQueue, 'meet-transcript-worker', job.workspaceId, 'meet transcript pass', {
            name: CALL_JOB,
            data: job,
            opts: { jobId: `meet-transcript-${job.action}-${job.callId}-${minute}` },
          }).catch((error) => logger.error(`${TAG} queueing a job failed`, { callId: job.callId, action: job.action, error }));
        }
        if (jobs.length > 0) logger.info(`${TAG} pass queued`, { jobs: jobs.length });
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

  /** The per-meeting jobs: run by the worker. */
  startProcessing(): void {
    const callQueue = this.ensureCallQueue();
    void callQueue.process(CALL_JOB, async (job) => {
      const done = await meetTranscriptService.runJob(job.data);
      if (done) logger.info(`${TAG} job done`, { action: job.data.action, callId: job.data.callId });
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

export const meetTranscriptQueue = new MeetTranscriptQueue();
