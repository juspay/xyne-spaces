import { prisma } from "../db.js";
import { errMsg } from "../lib/errors.js";
import { runErrorClass } from "../lib/run-error-class.js";
import { createLogger } from "../logger.js";
import { getSession } from "../lib/session-context.js";
import { spacesResultRoute } from "../lib/spaces-result.js";
import { deliverSpacesResult } from "../queue/spaces-result-queue.js";
import { cancelRunRecovery, handleRunCompletion } from "../queue/run-recovery-worker.js";

const log = createLogger("orphan-run-finalizer");

export interface OrphanRunRef {
  sessionId: string;
  agentSlug: string;
  userId?: string | null;
  conversationId?: string | null;
}

export async function finalizeOrphanedRun(
  run: OrphanRunRef,
  error: string,
  logPrefix = "orphan-finalizer",
): Promise<boolean> {
  await cancelRunRecovery(run.sessionId).catch((err) =>
    log.warn(`[${logPrefix}] cancelRunRecovery failed for ${run.sessionId}: ${errMsg(err)}`),
  );

  const updated = await prisma.agentRun.updateMany({
    where: { sessionId: run.sessionId, status: "running" },
    data: {
      status: "failed",
      error: runErrorClass(error),
      completedAt: new Date(),
      currentToolLabel: null,
    },
  });
  if (updated.count === 0) return false;

  // A step of Spaces that waits for it, also of a run without recovery (a capacity retry).
  const ctx = await getSession(run.sessionId).catch(() => null);
  const target = ctx?.resultForwardUrl ? spacesResultRoute(ctx.resultForwardUrl) : undefined;
  if (target) {
    await deliverSpacesResult(target, { sessionId: run.sessionId, status: "failed", result: "", error: "The run ended without an answer.", files: 0 }, ctx?.agentSlug && ctx.agentOrgId ? { slug: ctx.agentSlug, orgId: ctx.agentOrgId } : undefined)
      .catch((err) => log.error(`[${logPrefix}] the step waiting for ${run.sessionId} wasn't told: ${errMsg(err)}`));
  }

  await handleRunCompletion(run.sessionId, "failed", error).catch((err) =>
    log.warn(`[${logPrefix}] handleRunCompletion failed for orphan ${run.sessionId}: ${errMsg(err)}`),
  );
  return true;
}
