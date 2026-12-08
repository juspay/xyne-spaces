import Bull from 'bull';
import { CallType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { repositories } from '@/database/repositories';
import { runWithContext } from '@/database/tenant/context';

export interface TranscriptReadyJobData {
  /** The call's room name (Call.externalId). */
  callId: string;
  /** What the agent reported (transcript-ready `hasTranscript`). */
  hasTranscript: boolean;
}

const QUEUE_NAME = 'transcript-ready';
const JOB_NAME = 'process';
const TAG = '[TRANSCRIPT-READY]';
/** Above a slow summary run (LLM calls) with headroom; a job past it is retried. */
const JOB_TIMEOUT_MS = 15 * 60_000;

/**
 * One job per stored transcript version (a sealed transcript's entry count): a repeated webhook
 * for the same object is dropped, while a rejoin that stored more entries gets its own job.
 */
export function transcriptReadyJobId(callId: string, entryCount: number): string {
  return `transcript-ready:${callId}:${entryCount}`;
}

/**
 * The work after the agent's transcript-ready webhook: the summary (live calls) or the
 * note-taker pipeline (HEADLESS). The webhook answers once the job is in Redis, so a slow
 * summary never makes the agent retry, and a backend restart or deploy mid-run no longer loses
 * it: the stalled job is picked up again by another pod, and a job that throws is retried with
 * backoff. Both pipelines take a per-call lock (kept alive while they run) and are idempotent.
 *
 * Consumed in the API process, where this processing ran before it was queued.
 */
class TranscriptReadyQueue {
  private queue: Bull.Queue<TranscriptReadyJobData> | null = null;
  private consuming = false;

  private ensureQueue(): Bull.Queue<TranscriptReadyJobData> {
    if (this.queue) return this.queue;
    this.queue = new Bull<TranscriptReadyJobData>(QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        timeout: JOB_TIMEOUT_MS,
        // Kept for a while so a duplicate webhook for the same version is still deduplicated.
        removeOnComplete: 1000,
        removeOnFail: false,
      },
      // A rolling deploy can stall the same job more than once; Bull's default of 1 would fail it.
      settings: { maxStalledCount: 3 },
    });
    this.queue.on('error', (error) => {
      logger.error(`${TAG} Queue error:`, error);
    });
    return this.queue;
  }

  /**
   * Durably accepts a transcript for processing. With `entryCount` (a sealed transcript), one job
   * per version: false when that version is already queued or done, and a job that used up its
   * attempts is retried. Without it (a plaintext transcript, no count), every webhook is a job.
   */
  async enqueue(data: TranscriptReadyJobData, entryCount?: number): Promise<boolean> {
    const queue = this.ensureQueue();
    if (entryCount === undefined) {
      await queue.add(JOB_NAME, data);
      logger.info(`${TAG} enqueued | call_id=${data.callId}`);
      return true;
    }
    const jobId = transcriptReadyJobId(data.callId, entryCount);
    const existing = await queue.getJob(jobId);
    if (existing) {
      if (await existing.isFailed()) {
        await existing.retry();
        logger.info(`${TAG} retried_failed_job | call_id=${data.callId}, entry_count=${entryCount}`);
        return true;
      }
      logger.info(`${TAG} duplicate | call_id=${data.callId}, entry_count=${entryCount}`);
      return false;
    }
    await queue.add(JOB_NAME, data, { jobId });
    logger.info(`${TAG} enqueued | call_id=${data.callId}, entry_count=${entryCount}`);
    return true;
  }

  /** Registers the processor. Idempotent per process. */
  startConsumer(concurrency = 2): void {
    if (this.consuming) return;
    this.consuming = true;
    this.ensureQueue().process(JOB_NAME, concurrency, (job) => processTranscriptReady(job.data));
    this.ensureQueue().on('failed', (job, error) => {
      logger.error(`${TAG} job_failed | call_id=${job?.data?.callId}, attempt=${job?.attemptsMade}`, error);
    });
    logger.info(`${TAG} Consumer started (concurrency=${concurrency})`);
  }

  async close(): Promise<void> {
    if (!this.queue) return;
    // doNotWaitJobs: a running job stalls and another pod picks it up.
    await this.queue.close(true);
    this.queue = null;
    this.consuming = false;
  }
}

/** Reads the call again, then runs its pipeline in the call's workspace. */
export async function processTranscriptReady({ callId, hasTranscript }: TranscriptReadyJobData): Promise<void> {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) {
    logger.warn(`${TAG} skipped | call_id=${callId}, reason=call_not_found`);
    return;
  }
  await runWithContext({ userId: call.createdByUserId, workspaceId: call.workspaceId }, async () => {
    // Imported here: both services pull in most of the backend, which the queue module should not.
    if (call.callType === CallType.HEADLESS) {
      const { noteTakerTranscriptService } = await import('@/services/noteTakerTranscriptService');
      await noteTakerTranscriptService.processTranscript(call, hasTranscript);
      return;
    }
    const callMessage = await repositories.messages.findHeadMessageByCallId(callId);
    if (!callMessage) {
      logger.error(`${TAG} skipped | call_id=${callId}, reason=no_call_message`);
      return;
    }
    const { transcriptService } = await import('@/services/transcriptService');
    await transcriptService.processCallWithSummary(callId, callMessage.messageId, hasTranscript, { rethrowSealedSummaryFailure: true });
  });
}

export const transcriptReadyQueue = new TranscriptReadyQueue();
