import { agentRunRepository } from "../../repositories/agentRunRepository.js";
import { redisService } from "../../redis.js";
import { getRunExecutionQueue } from "../../queue/run-execution-queue.js";
import { getSlotOwner } from "../message-queue.js";
import {
  formatStatusPanel,
  type StatusOwnership,
  type StatusQueueState,
  type StatusRunSnapshot,
  type StatusToolInvocation,
} from "./status-panel.js";
import type { WebhookCommandCtx } from "./context.js";
import { sharedRuns } from "../../acl/policies/agent-run.js";
import { currentPrincipal } from "../../acl/principal.js";

const PRIVATE_RUN = "**Status** — this thread's current run is private to whoever started it, so its details aren't posted here.";

function parseInvocations(raw: unknown): StatusToolInvocation[] {
  if (!Array.isArray(raw)) return [];
  const out: StatusToolInvocation[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const toolName = typeof rec.toolName === "string" ? rec.toolName : typeof rec.name === "string" ? rec.name : null;
    if (!toolName) continue;
    out.push({
      toolName,
      ...(typeof rec.status === "string" ? { status: rec.status } : {}),
      ...(typeof rec.isError === "boolean" ? { isError: rec.isError } : {}),
      ...(typeof rec.durationMs === "number" ? { durationMs: rec.durationMs } : {}),
      ...(typeof rec.startedAt === "string" ? { startedAt: rec.startedAt } : {}),
    });
  }
  return out;
}

/** The thread's current run; "private" when it used someone's own credential, the caller's too: the whole thread reads the reply. */
async function loadRun(ctx: WebhookCommandCtx): Promise<StatusRunSnapshot | "private" | null> {
  const conversationId = ctx.payload.conversationId;
  if (!conversationId) return null;
  try {
    let sessionId: string | undefined;
    try {
      const owner = await getSlotOwner(conversationId, ctx.agent.slug);
      sessionId = owner?.sessionId;
    } catch {
      sessionId = undefined;
    }

    const p = currentPrincipal();
    if (p) await sharedRuns(p, conversationId, ctx.agent.slug);
    const active = sessionId ? await agentRunRepository.findBySessionId(sessionId) : null;
    if (sessionId && !active) return "private";
    const row = active ?? (await agentRunRepository.findLatestByConversation(conversationId, ctx.agent.slug));
    if (!row) return null;
    if (row.usedUserToken) return "private";

    return {
      sessionId: row.sessionId,
      status: row.status,
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? null,
      provider: row.provider ?? null,
      model: row.model ?? null,
      currentToolLabel: row.currentToolLabel ?? null,
      error: row.error ?? null,
      toolInvocations: parseInvocations(row.toolInvocations),
    };
  } catch (err) {
    ctx.log.warn("/status run lookup failed", { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

async function loadOwnership(sessionId: string): Promise<StatusOwnership | null> {
  try {
    const redis = redisService.getConnection();
    const key = `claw:run-owner:${sessionId}`;
    const holder = await redis.get(key);
    if (!holder) return null;
    const ttlMs = await redis.pttl(key);
    return { holder, ttlMs: typeof ttlMs === "number" && ttlMs > 0 ? ttlMs : null };
  } catch {
    return null;
  }
}

async function loadQueueState(sessionId: string): Promise<StatusQueueState | null> {
  try {
    const job = await getRunExecutionQueue().getJob(sessionId);
    if (!job) return null;
    const state = await job.getState();
    const attempts = typeof job.attemptsStarted === "number" ? job.attemptsStarted : job.attemptsMade;
    return {
      state,
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(typeof job.delay === "number" ? { delayMs: job.delay } : {}),
    };
  } catch {
    return null;
  }
}

export async function handleStatus(ctx: WebhookCommandCtx): Promise<void> {
  let markdown: string;
  try {
    const run = await loadRun(ctx);
    if (run === "private") {
      await ctx.reply(PRIVATE_RUN, "Failed to post /status reply");
      return;
    }
    const ownership = run ? await loadOwnership(run.sessionId) : null;
    const queue = run ? await loadQueueState(run.sessionId) : null;
    markdown = formatStatusPanel({
      agentSlug: ctx.agent.slug,
      now: new Date(),
      run,
      ownership,
      queue,
    });
  } catch (err) {
    ctx.log.warn("/status panel build failed", { error: err instanceof Error ? err.message : String(err) });
    markdown = "**Status** — could not read the run state right now. Try again in a moment.";
  }
  await ctx.reply(markdown, "Failed to post /status reply");
}
