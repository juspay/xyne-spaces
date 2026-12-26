import { Queue } from "bullmq";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { createLogger } from "../logger.js";

const log = createLogger("run-execution-queue");

export type RunExecutionJobData = Record<string, unknown> & { sessionId: string };

const QUEUE_NAME = "run-execution";

function maxAttempts(): number {
  const parsed = CONFIG.runQueueMaxAttempts;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 4;
}

let queue: Queue<RunExecutionJobData> | undefined;

export function getRunExecutionQueue(): Queue<RunExecutionJobData> {
  if (!queue) {
    const connection = redisService.getConnection();
    const opts = (connection as { options?: { host?: string; port?: number } }).options;
    log.info(`[run-queue] queue bound queue=${QUEUE_NAME} redis=${opts?.host ?? "?"}:${opts?.port ?? "?"}`);
    queue = new Queue<RunExecutionJobData>(QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: maxAttempts(),
        backoff: { type: "exponential", delay: 15_000 },
        // The job holds the forward body (G4: markers, but still run context): gone once done, a failed one after an hour.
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
  await q.add(payload.sessionId, payload, { jobId: payload.sessionId });
}

const WAITING_STATES = new Set(["waiting", "delayed", "prioritized", "waiting-children"]);

export async function isRunWaitingInQueue(sessionId: string): Promise<boolean> {
  const job = await getRunExecutionQueue().getJob(sessionId);
  if (!job) return false;
  return WAITING_STATES.has(await job.getState());
}

/** Waiting in the queue, or being taken from it by a runtime pod that may not own it yet. */
export async function isRunInQueue(sessionId: string): Promise<boolean> {
  const state = await (await getRunExecutionQueue().getJob(sessionId))?.getState();
  return state === "active" || (state !== undefined && WAITING_STATES.has(state));
}

export const RUN_EXECUTION_QUEUE_NAME = QUEUE_NAME;
