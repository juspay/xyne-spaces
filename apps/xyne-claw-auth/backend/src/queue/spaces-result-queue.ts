/**
 * Delivers a run's result to the Spaces step that waits for it (lib/spaces-result.ts). The delivery is
 * a stored job, so it outlives a restart and an outage. When Spaces won't take the result, the step is
 * told that the run failed, as a job of its own.
 */
import { Queue, Worker, type Job } from "bullmq";
import { z } from "zod";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { DataPlaneError } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { agentOfRun, postSpacesResult, type ResultAgent, type SpacesResult } from "../lib/spaces-result.js";
import { sealJob, withJobData, type SealedJob } from "./sealed-job.js";

const log = createLogger("spaces-result-queue");

const QUEUE_NAME = "spaces-results-sealed";
/** Between the tries of one delivery, about two hours in all. */
const WAITS_MS = [2_000, 10_000, 30_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000];
const NOT_DELIVERED = "The agent's answer could not be delivered.";

interface Delivery {
  url: string;
  result: SpacesResult;
  agent: ResultAgent;
}

let queue: Queue<SealedJob> | undefined;
let worker: Worker<SealedJob> | undefined;

function getQueue(): Queue<SealedJob> {
  queue ??= new Queue<SealedJob>(QUEUE_NAME, {
    connection: redisService.getConnection(),
    defaultJobOptions: { attempts: WAITS_MS.length + 1, backoff: { type: "custom" }, removeOnComplete: true, removeOnFail: true },
  });
  return queue;
}

/** Tried a few times: the run's end is recorded already, so nothing sends its result again. */
async function add(id: string, delivery: Delivery): Promise<void> {
  const data = sealJob(QUEUE_NAME, id, delivery);
  for (let left = 3; ; left--) {
    try {
      await getQueue().add("deliver", data, { jobId: id });
      return;
    } catch (err) {
      if (left === 0) throw err;
      log.warn(`[spaces-result] not stored yet: ${errMsg(err)}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

/**
 * Hands `result` over for delivery to `target`. A run of Spaces takes one result: while one is on its
 * way, another for the same run is dropped. `agent` is needed when the run has no row.
 */
export async function deliverSpacesResult(target: URL, result: SpacesResult, agent?: ResultAgent): Promise<void> {
  const run = z.string().min(1).parse(target.searchParams.get("runId"));
  await add(`result-${run}`, { url: target.toString(), result, agent: agent ?? (await agentOfRun(result.sessionId)) });
}

/** Whether another try may succeed. Two versions of the encryption service may disagree on the manifest for a while. */
const mayPass = (status: number, reason?: string): boolean => status >= 500 || status === 429 || reason === "stale-manifest"
  // A data plane of the release before, without this route.
  || (status === 404 && reason === "not found");

const errorOf = async (res: Response): Promise<unknown> => ((await res.json().catch(() => null)) as { error?: unknown } | null)?.error;

export async function processDelivery(job: Pick<Job, "id" | "attemptsMade">, { url, result, agent }: Delivery): Promise<void> {
  const session = `session=${result.sessionId ?? "?"}`;
  let why: string;
  let again: boolean;
  try {
    const res = await postSpacesResult(new URL(url), result, agent);
    if (res.ok) return;
    // Nothing waits for it (any more): an earlier try was taken, or the step is over.
    if (res.status === 410 || (res.status === 404 && (await errorOf(res)) === "execution not found")) {
      log.info(`[spaces-result] nothing waits for the result ${session} status=${res.status}`);
      return;
    }
    why = `http_${res.status}`;
    // 404 otherwise: a Spaces of the release before, without this route.
    again = res.status === 404 || mayPass(res.status);
  } catch (err) {
    why = errMsg(err);
    again = !(err instanceof DataPlaneError) || mayPass(err.status, err.reason);
  }
  if (again && job.attemptsMade < WAITS_MS.length) {
    log.warn(`[spaces-result] not taken yet ${session}: ${why}`);
    throw new Error(why);
  }
  const told = `${job.id}-failed`;
  const isNotice = !!job.id?.endsWith("-failed");
  log.error(`[spaces-result] result not delivered ${session}: ${why}`, { event: "result_forward_failed", sessionId: result.sessionId, outcome: isNotice ? "step_not_told" : "not_sent", internal: true });
  if (!isNotice) await add(told, { url, agent, result: { sessionId: result.sessionId, status: "failed", result: "", error: NOT_DELIVERED, files: 0 } });
}

export function initSpacesResultWorker(): void {
  if (worker) return;
  worker = new Worker<SealedJob>(QUEUE_NAME, withJobData<Delivery, void>(QUEUE_NAME, processDelivery), {
    connection: redisService.getConnection(),
    concurrency: 10,
    settings: { backoffStrategy: (attemptsMade: number) => WAITS_MS[attemptsMade - 1] ?? WAITS_MS.at(-1)! },
  });
  worker.on("error", (err) => log.error(`[spaces-result] worker: ${err.message}`));
  log.info("[spaces-result] worker started");
}

export async function closeSpacesResultWorker(): Promise<void> {
  await worker?.close();
  worker = undefined;
}
