/**
 * Whether a run's token outlived its run. A token lasts 6 h (lib/session-tokens.ts), a run usually
 * minutes: the run gates (requireAgentRun, requireSessionToken) take it only until shortly after the
 * run's row says it finished. An agent the run called carries the run's session id, so it ends with it.
 *
 * Results, progress and usage come as a run ends or after it, on their own checks
 * (requireResultToken, lib/llm-usage.ts), and are not asked this.
 */
import { prisma } from "../db.js";
import { servicePrincipal } from "../acl/identity.js";
import { runAs } from "../acl/principal.js";
import type { SessionTokenPayload } from "./session-tokens.js";

/** What a finishing run still does with its token: free its session lock, record recalled memories. */
export const ENDED_GRACE_MS = 5 * 60_000;

/** How long an answer is reused: a run makes many calls, and one that just ended has the grace anyway. */
const CACHE_MS = 30_000;
const cache = new Map<string, { completedAt: number | null; at: number }>();

/** When the session's run finished; null while it runs, or when it has no row (a failed write is only logged). */
async function finishedAt(sessionId: string): Promise<number | null> {
  const hit = cache.get(sessionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.completedAt;
  const row = await runAs(servicePrincipal("run-lookup"), () =>
    prisma.agentRun.findUnique({ where: { sessionId }, select: { status: true, completedAt: true } }));
  const completedAt = row && row.status !== "running" ? (row.completedAt?.getTime() ?? null) : null;
  cache.delete(sessionId);
  cache.set(sessionId, { completedAt, at: Date.now() });
  if (cache.size > 5000) cache.delete(cache.keys().next().value!);
  return completedAt;
}

/**
 * True once `run`'s run finished more than the grace ago. A workflow step sent again keeps its
 * session id, and its row the first attempt's finish: a token first issued after that finish is the
 * new attempt's, and still good. Throws when the database can't say.
 */
export async function runEnded(run: Pick<SessionTokenPayload, "sid" | "iat" | "oiat">): Promise<boolean> {
  const completedAt = await finishedAt(run.sid);
  if (completedAt === null || Date.now() - completedAt < ENDED_GRACE_MS) return false;
  return (run.oiat ?? run.iat) * 1000 <= completedAt;
}
