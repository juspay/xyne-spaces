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
import { createLogger, createTraceId } from "../logger.js";
import { backfillBatches } from "../services/memoryCronService.js";
import { currentPrincipal, runAs } from "../acl/principal.js";
import { agentView } from "../acl/policies/agent-run.js";
import { userPrincipal } from "../acl/identity.js";
import { AGENT_BACKFILL_QUEUE_NAME, type AgentBackfillJobData } from "./agent-backfill-queue.js";

const logger = createLogger("agent-backfill-worker", createTraceId());

let worker: Worker<AgentBackfillJobData> | undefined;

export async function runAgentBackfillJob(job: Pick<Job<AgentBackfillJobData>, "id" | "data">) {
  const { orgId, agentSlug, from, to, requestedBy } = job.data;
  // Jobs queued before orgId/requestedBy were required name no org or person to act as: drop them.
  if (!orgId || !requestedBy) {
    logger.warn("[agent-backfill] skipping job with no orgId or requestedBy", { agentSlug, jobId: job.id });
    return { skipped: true as const };
  }
  logger.info("[agent-backfill] start", { orgId, agentSlug, from, to, requestedBy, jobId: job.id });
  // As the person who asked for it, in the agent's org (the route checked they may edit it);
  // the agent view opens that agent's runs in the org, whoever ran them.
  const summary = await runAs(await userPrincipal(requestedBy, orgId), async () => {
    if (!(await agentView(currentPrincipal()!, agentSlug))) throw new Error(`agent-backfill: ${requestedBy} may no longer edit ${agentSlug}`);
    return backfillBatches(orgId, agentSlug, { from, to });
  });
  logger.info("[agent-backfill] done", { agentSlug, jobId: job.id, ...summary });
  return summary;
}

export function initAgentBackfillWorker(): Worker<AgentBackfillJobData> {
  worker = new Worker<AgentBackfillJobData>(
    AGENT_BACKFILL_QUEUE_NAME,
    runAgentBackfillJob,
    {
      connection: redisService.getConnection(),
      concurrency: 1,
    },
  );

  worker.on("failed", (job, err) => {
    logger.error("[agent-backfill] job failed", {
      jobId: job?.id,
      agentSlug: job?.data?.agentSlug,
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
