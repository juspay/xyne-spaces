import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { callRecordingService } from '@/services/callRecordingService';
import { forEachWorkspace } from '@/bypassAcl/tenantUtils';

const TAG = '[RECORDER-SWEEP]';
const JOB_NAME = 'recorder-sweep';
const EVERY_MINUTE = '* * * * *';

class RecorderSweepQueue {
  private queue: Bull.Queue<Record<string, never>> | null = null;

  async initialize(): Promise<void> {
    if (this.queue) return;
    try {
      this.queue = new Bull<Record<string, never>>(JOB_NAME, {
        redis: { ...redisService.getRedisConfig(), lazyConnect: false },
        defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
      });

      // One workspace at a time, each pass inside that workspace's scope.
      this.queue.process(JOB_NAME, async () => {
        await forEachWorkspace(
          ['CallRecording', 'Call'],
          'recorder sweep: settle recordings stuck waiting for a recorder, one workspace at a time',
          'recorder-sweep-queue',
          async () => await callRecordingService.sweepRecorderJobs(),
        );
      });
      this.queue.on('failed', (job, error) => logger.error(`${TAG} pass ${job.id} failed:`, error));
      this.queue.on('error', (error) => logger.error(`${TAG} queue error:`, error));

      for (const job of await this.queue.getRepeatableJobs()) {
        await this.queue.removeRepeatableByKey(job.key);
      }
      await this.queue.add(JOB_NAME, {}, { repeat: { cron: EVERY_MINUTE }, jobId: `${JOB_NAME}-repeatable` });
      logger.info(`${TAG} queue initialized (every minute)`);
    } catch (error) {
      logger.error(`${TAG} failed to initialize queue:`, error);
      this.queue = null;
    }
  }

  async close(): Promise<void> {
    await this.queue?.close();
    this.queue = null;
  }
}

export const recorderSweepQueue = new RecorderSweepQueue();
