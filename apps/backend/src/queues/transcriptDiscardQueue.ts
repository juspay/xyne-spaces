import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { isTranscriptDiscarded } from '@/utils/transcriptDiscard';

export interface TranscriptDiscardJobData {
  /** The call's room name (Call.externalId). */
  callId: string;
  workspaceId: string;
}

const QUEUE_NAME = 'transcript-discard';
const JOB_NAME = 'delete';
const TAG = '[TRANSCRIPT-DISCARD]';
/** The host chooses just before the call ends: wait for the agent to write its last file. */
const INITIAL_DELAY_MS = 5 * 60_000;

/**
 * Deletes the transcript files of a call whose host chose to discard them, and retries until
 * they are gone: 10 attempts with growing waits (1, 3, 7... minutes), about 17 hours in all.
 * Consumed in the API process, like transcriptReadyQueue.
 */
class TranscriptDiscardQueue {
  private queue: Bull.Queue<TranscriptDiscardJobData> | null = null;
  private consuming = false;

  private ensureQueue(): Bull.Queue<TranscriptDiscardJobData> {
    if (this.queue) return this.queue;
    this.queue = new Bull<TranscriptDiscardJobData>(QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: {
        attempts: 10,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
      settings: { maxStalledCount: 3 },
    });
    this.queue.on('error', (error) => {
      logger.error(`${TAG} Queue error:`, error);
    });
    return this.queue;
  }

  /** Deleting is idempotent, so a second job for the same call is harmless. */
  async enqueue(data: TranscriptDiscardJobData): Promise<void> {
    await this.ensureQueue().add(JOB_NAME, data, { delay: INITIAL_DELAY_MS });
    logger.info(`${TAG} enqueued | call_id=${data.callId}`);
  }

  /** Registers the processor. Idempotent per process. */
  startConsumer(): void {
    if (this.consuming) return;
    this.consuming = true;
    void this.ensureQueue().process(JOB_NAME, 2, (job) => processTranscriptDiscard(job.data));
    this.ensureQueue().on('failed', (job, error) => {
      const gaveUp = job.attemptsMade >= (job.opts.attempts ?? 1);
      logger.error(`${TAG} ${gaveUp ? 'gave_up' : 'attempt_failed'} | call_id=${job.data.callId}, attempt=${job.attemptsMade}`, error);
    });
    logger.info(`${TAG} Consumer started`);
  }

  async close(): Promise<void> {
    if (!this.queue) return;
    // doNotWaitJobs: a running job stalls and another pod picks it up.
    await this.queue.close(true);
    this.queue = null;
    this.consuming = false;
  }
}

/** Reads the call again (the host may have changed the choice to keep), then deletes the files. */
async function processTranscriptDiscard({ callId, workspaceId }: TranscriptDiscardJobData): Promise<void> {
  // Imported here: both pull in most of the backend, and transcriptService imports this file.
  const { findCallByExternalIdInWorkspace } = await import('@/bypassAcl/queueServices');
  const call = await findCallByExternalIdInWorkspace(callId, workspaceId);
  if (call && !isTranscriptDiscarded(call)) {
    logger.info(`${TAG} skipped | call_id=${callId}, reason=not_discarded`);
    return;
  }
  const { transcriptService } = await import('@/services/transcriptService');
  await transcriptService.deleteTranscriptArtifacts(callId);
}

export const transcriptDiscardQueue = new TranscriptDiscardQueue();
