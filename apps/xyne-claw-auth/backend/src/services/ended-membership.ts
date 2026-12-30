/**
 * The runs of a person who is no longer a member. They act in no org (acl/identity.ts), so a run
 * left going can't record its own end: it is ended here, in the org it ran in.
 */
import { prisma } from "../db.js";
import { currentPrincipal, runAs } from "../acl/principal.js";
import { storedRun, userPrincipalIn } from "../acl/identity.js";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { errMsg } from "../lib/errors.js";
import { cancelRun } from "../lib/run-control.js";
import { createLogger } from "../logger.js";
import { finalizeOrphanedRun } from "./orphan-run-finalizer.js";

const log = createLogger("ended-membership");
const REASON = "the run's person is not in its org";

/** Stop and close what `userId` has running in `orgId`, once they left it. Never throws. */
export async function endRunsOfFormerMember(userId: string, orgId: string): Promise<void> {
  try {
    const person = await userPrincipalIn(userId, orgId);
    await runAs(person, async () => {
      const runs = await prisma.agentRun.findMany({
        where: { userId: { in: [...person.ids] }, orgId, status: "running" },
        select: { sessionId: true, agentSlug: true, userId: true, conversationId: true },
      });
      for (const run of runs) {
        try {
          const stopped = await cancelRun(run.sessionId, run.userId ?? userId);
          if (stopped.status !== 200) log.warn(`[ended-membership] cancel of ${run.sessionId} returned HTTP ${stopped.status}`);
          const { status } = stopped.body as { status?: string };
          // A run the runtime stops reports its end, which frees its conversation; one it doesn't know never does.
          if (status === "not_running") {
            const { freeConversationOf } = await import("../routes/webhook.js");
            await freeConversationOf(run, () => finalizeOrphanedRun(run, REASON, "ended-membership"));
          } else {
            await finalizeOrphanedRun(run, REASON, "ended-membership");
          }
        } catch (err) {
          log.warn(`[ended-membership] could not end ${run.sessionId}: ${errMsg(err)}`);
        }
      }
    });
  } catch (err) {
    log.warn(`[ended-membership] could not end the runs of ${userId}: ${errMsg(err)}`);
  }
}

/** Close a run whose result arrives after its person left; false when they are still in its org. Never throws. */
export async function closeRunOfFormerMember(sessionId: string): Promise<boolean> {
  const p = currentPrincipal();
  if (p?.kind !== "run" || p.sessionId !== sessionId || p.orgId || isAgentRunUser(p.userId)) return false;
  try {
    const row = await storedRun(sessionId);
    if (!row?.orgId || !row.userId || !p.ids.includes(row.userId)) return false;
    const run = { sessionId, agentSlug: row.agentSlug };
    await runAs(await userPrincipalIn(row.userId, row.orgId), () => finalizeOrphanedRun(run, REASON, "ended-membership"));
    return true;
  } catch (err) {
    log.warn(`[ended-membership] could not close ${sessionId}: ${errMsg(err)}`);
    return false;
  }
}
