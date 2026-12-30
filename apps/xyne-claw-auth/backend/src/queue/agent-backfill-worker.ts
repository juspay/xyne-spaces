/**
 * Worker for the shared-agent memory backfill queue. Runs `backfillBatches`
 * (walk date range → create pending batches → auto-curate each session via the
 * curator LLM) OUT of the HTTP request path so it can't 504. See
 * agent-backfill-queue.ts for why.
 *
 * concurrency=1: the curator LLM is heavy and shares LiteLLM slots with live
 * agent runs — one backfill at a time keeps it from starving interactive load.
 */

import { Worker, type Job } from "bullmq";
import { errMsg } from "../lib/errors.js";
import { redisService } from "../redis.js";
import { openJob, withJobData, type SealedJob } from "./sealed-job.js";
import { createLogger, createTraceId } from "../logger.js";
import { backfillBatches } from "../services/memoryCronService.js";
import { currentPrincipal, runAs } from "../acl/principal.js";
import { agentView } from "../acl/policies/agent-run.js";
import { userPrincipal } from "../acl/identity.js";
import { AGENT_BACKFILL_QUEUE_NAME, type AgentBackfillJobData } from "./agent-backfill-queue.js";

const logger = createLogger("agent-backfill-worker", createTraceId());

let worker: Worker<SealedJob> | undefined;

/**
 * A backfill, as the person who asked for it, in the agent's org. The route checked they may edit
 * the agent; it is checked again here, and that check opens the agent's runs, whoever ran them.
 */
export async function runAgentBackfillJob(job: Pick<Job<SealedJob>, "id">, data: AgentBackfillJobData) {
  const { orgId, agentSlug, from, to, requestedBy } = data;
  logger.info("[agent-backfill] start", { orgId, agentSlug, from, to, requestedBy, jobId: job.id });
  const summary = await runAs(await userPrincipal(requestedBy, orgId), async () => {
    if (!(await agentView(currentPrincipal()!, agentSlug))) throw new Error(`agent-backfill: ${requestedBy} may no longer edit ${agentSlug}`);
    return backfillBatches(orgId, agentSlug, { from, to });
  });
  logger.info("[agent-backfill] done", { agentSlug, jobId: job.id, ...summary });
  return summary;
}

export function initAgentBackfillWorker(): Worker<SealedJob> {
  worker = new Worker<SealedJob>(
    AGENT_BACKFILL_QUEUE_NAME,
    withJobData(AGENT_BACKFILL_QUEUE_NAME, runAgentBackfillJob),
    {
      connection: redisService.getConnection(),
      concurrency: 1,
    },
  );

  worker.on("failed", (job, err) => {
    logger.error("[agent-backfill] job failed", {
      jobId: job?.id,
      agentSlug: openJob<AgentBackfillJobData>(AGENT_BACKFILL_QUEUE_NAME, job)?.agentSlug,
      err: errMsg(err),
    });
  });

  return worker;
}

export async function closeAgentBackfillWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = undefined;
  }
}
