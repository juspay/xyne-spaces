import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { meetTranscriptService, type MeetTranscriptJob } from '@/services/meetTranscriptService';

const TAG = '[MEET-TRANSCRIPT]';
/** One meeting's work (turn transcription on, capture a sitting, save the transcript), for its Call. */
const CALL_QUEUE_NAME = 'meet-transcript-call';
const CALL_JOB = 'meet-transcript-call';

/**
 * Meet transcripts' per-meeting jobs (see meetTranscriptService): turning Google Meet's
 * transcription on for an opted-in organiser's meeting and saving its transcript once it
 * ended. The worker runs them.
 */
class MeetTranscriptQueue {
  private callQueue: Bull.Queue<MeetTranscriptJob> | null = null;

  private ensureCallQueue(): Bull.Queue<MeetTranscriptJob> {
    if (this.callQueue) return this.callQueue;
    this.callQueue = new Bull<MeetTranscriptJob>(CALL_QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
    });
    this.callQueue.on('failed', (job, error) => logger.error(`${TAG} job ${job.id} failed:`, error));
    this.callQueue.on('error', (error) => logger.error(`${TAG} call queue error:`, error));
    return this.callQueue;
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
    await this.callQueue?.close();
    this.callQueue = null;
  }
}

export const meetTranscriptQueue = new MeetTranscriptQueue();
