import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import { laneQueueName } from './lanes.js';
import { processJob, type PipelineDeps } from './pipeline.js';
import type { IndexJob, Lane } from './types.js';

/** Kept apart from the backend's Bull queues, which use Bull's default prefix 'bull'. */
export const QUEUE_PREFIX = 'orch';

export interface LaneWorkerOptions {
  connection: ConnectionOptions;
  /** The lanes this process serves, so each lane can run in its own deployment. */
  lanes: Lane[];
  /**
   * Jobs a lane's worker runs at once (default 1): one number for every lane, or per lane. Above 1, two jobs for one
   * document can run together, as with more replicas.
   */
  concurrency?: number | Partial<Record<Lane, number>>;
  logError: (message: string, error: unknown) => void;
  /** Runs each job inside the host's context, e.g. so its database reads keep encrypted columns encrypted. */
  runJob?: <T>(run: () => Promise<T>, job: IndexJob) => Promise<T>;
}

/** Jobs a lane's worker runs at once when the options name none. */
const DEFAULT_CONCURRENCY = 1;

/** A lane's concurrency from the options: the one number, else its own, else DEFAULT_CONCURRENCY. */
function concurrencyFor(lane: Lane, concurrency: LaneWorkerOptions['concurrency']): number {
  if (typeof concurrency === 'number') {
    return concurrency;
  }
  return concurrency?.[lane] ?? DEFAULT_CONCURRENCY;
}

/**
 * One worker per lane, by default taking one job at a time, so jobs for a document run in the order they were added.
 * Retries and backoff are set on the job when it is added; a job that fails its last attempt marks the row FAILED.
 * The 'ocr' lane is served by the file flow, not here.
 */
export function startLaneWorkers(deps: PipelineDeps, options: LaneWorkerOptions): Worker<IndexJob>[] {
  const lanes = options.lanes.filter(lane => lane !== 'ocr');
  return lanes.map(lane => startLaneWorker(lane, deps, options));
}

function startLaneWorker(lane: Lane, deps: PipelineDeps, options: LaneWorkerOptions): Worker<IndexJob> {
  async function processLaneJob(job: Job<IndexJob>): Promise<void> {
    // Free the key before reading anything, so a change that lands while this job runs queues one more job
    // instead of being dropped as a duplicate of this one.
    if (job.data.dedupeKey) {
      await job.removeDeduplicationKey();
    }
    const run = () => processJob(job.data, deps);
    if (options.runJob) {
      return options.runJob(run, job.data);
    }
    return run();
  }

  function onFailed(job: Job<IndexJob> | undefined, error: Error): void {
    if (!job) {
      return;
    }
    const attemptsAllowed = job.opts.attempts ?? 1;
    if (job.attemptsMade < attemptsAllowed) {
      return;
    }
    const doc = `${job.data.schema}/${job.data.docId}`;
    options.logError(`[orchestrator] ${lane}: ${doc} failed after ${job.attemptsMade} attempts`, error);
    deps.onStatus?.(job.data, 'FAILED').catch(statusError => {
      options.logError(`[orchestrator] ${lane}: could not mark ${doc} FAILED`, statusError);
    });
  }

  // A worker without an 'error' listener would crash the process on a Redis hiccup.
  function onError(error: Error): void {
    options.logError(`[orchestrator] ${lane} worker error`, error);
  }

  const worker = new Worker<IndexJob>(laneQueueName(lane), processLaneJob, {
    connection: options.connection,
    prefix: QUEUE_PREFIX,
    concurrency: concurrencyFor(lane, options.concurrency),
  });
  worker.on('failed', onFailed);
  worker.on('error', onError);
  return worker;
}
