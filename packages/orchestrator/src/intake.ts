import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { laneFor, laneQueueName } from './lanes.js';
import type { IndexJob, Lane } from './types.js';
import { QUEUE_PREFIX } from './worker.js';

/** Tries per job before it is marked FAILED, as the backend's Vespa queues today. */
const DEFAULT_ATTEMPTS = 3;
/** First retry delay in ms, doubled on each retry, as the backend's Vespa queues today. */
const DEFAULT_BACKOFF_MS = 2000;
/** Completed jobs kept in Redis for inspection. Failed jobs are all kept, so they can be refed. */
const KEEP_COMPLETED_JOBS = 1000;
const REMOVE_FAILED_JOBS = false;

export interface IntakeOptions {
  connection: ConnectionOptions;
  /** Tries per job before it is marked FAILED (DEFAULT_ATTEMPTS). */
  attempts?: number;
  /** First retry delay in ms, doubled on each retry (DEFAULT_BACKOFF_MS). */
  backoffMs?: number;
}

export interface Intake {
  add(job: IndexJob): Promise<void>;
  close(): Promise<void>;
}

/** Puts jobs on their lane's queue. Once add() resolves the job is in Redis and will be processed. */
export function createIntake(options: IntakeOptions): Intake {
  const queues = new Map<Lane, Queue<IndexJob>>();

  function queueFor(lane: Lane): Queue<IndexJob> {
    const existing = queues.get(lane);
    if (existing) {
      return existing;
    }
    const queue = new Queue<IndexJob>(laneQueueName(lane), { connection: options.connection, prefix: QUEUE_PREFIX });
    queues.set(lane, queue);
    return queue;
  }

  function jobOptions(job: IndexJob): JobsOptions {
    const jobOpts: JobsOptions = {
      priority: job.priority,
      attempts: options.attempts ?? DEFAULT_ATTEMPTS,
      backoff: { type: 'exponential', delay: options.backoffMs ?? DEFAULT_BACKOFF_MS },
      removeOnComplete: KEEP_COMPLETED_JOBS,
      removeOnFail: REMOVE_FAILED_JOBS,
    };
    if (job.dedupeKey) {
      jobOpts.deduplication = { id: job.dedupeKey };
    }
    return jobOpts;
  }

  async function add(job: IndexJob): Promise<void> {
    const queue = queueFor(laneFor(job));
    await queue.add(job.jobType, job, jobOptions(job));
  }

  async function close(): Promise<void> {
    const closing = [...queues.values()].map(queue => queue.close());
    await Promise.all(closing);
  }

  return { add, close };
}
