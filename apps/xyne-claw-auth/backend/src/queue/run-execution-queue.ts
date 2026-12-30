import { Queue } from "bullmq";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { createLogger } from "../logger.js";
import { openJob, sealJob, type SealedJob } from "./sealed-job.js";

const log = createLogger("run-execution-queue");

export type RunExecutionJobData = Record<string, unknown> & { sessionId: string };

const QUEUE_NAME = "run-execution-sealed";

function maxAttempts(): number {
  const parsed = CONFIG.runQueueMaxAttempts;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 4;
}

let queue: Queue<SealedJob> | undefined;

export function getRunExecutionQueue(): Queue<SealedJob> {
  if (!queue) {
    const connection = redisService.getConnection();
    const opts = (connection as { options?: { host?: string; port?: number } }).options;
    log.info(`[run-queue] queue bound queue=${QUEUE_NAME} redis=${opts?.host ?? "?"}:${opts?.port ?? "?"}`);
    queue = new Queue<SealedJob>(QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: maxAttempts(),
        backoff: { type: "exponential", delay: 15_000 },
        // The job holds the forward body, sealed: gone once done, a failed one after an hour.
        removeOnComplete: true,
        removeOnFail: { age: 3_600 },
      },
    });
  }
  return queue;
}

export async function enqueueRun(payload: RunExecutionJobData): Promise<void> {
  const q = getRunExecutionQueue();
  const existing = await q.getJob(payload.sessionId);
  if (existing) {
    const state = await existing.getState();
    if (state === "completed" || state === "failed") {
      await existing.remove();
    }
  }
  await q.add(payload.sessionId, sealJob(QUEUE_NAME, payload.sessionId, payload), { jobId: payload.sessionId });
}

/** The waiting run `sessionId` as it was queued, for the runtime that starts it (routes/run-token.ts); null when there is none. */
export async function openQueuedRun(sessionId: string): Promise<RunExecutionJobData | null> {
  const run = openJob<RunExecutionJobData>(QUEUE_NAME, await getRunExecutionQueue().getJob(sessionId));
  return run?.sessionId === sessionId ? run : null;
}

const WAITING_STATES = new Set(["waiting", "delayed", "prioritized", "waiting-children"]);

export async function isRunWaitingInQueue(sessionId: string): Promise<boolean> {
  const job = await getRunExecutionQueue().getJob(sessionId);
  if (!job) return false;
  return WAITING_STATES.has(await job.getState());
}

export const RUN_EXECUTION_QUEUE_NAME = QUEUE_NAME;
