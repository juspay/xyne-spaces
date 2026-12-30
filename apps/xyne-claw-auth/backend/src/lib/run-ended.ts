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

/**
 * How long a finished run's token is still taken: for the pod's cleanup, which is code only, no LLM
 * call. A run can be marked finished before its pod is done (someone pressed Stop): the pod still
 * writes the rest of the chat history, uploads it to the bucket, then releases the session lock with
 * this token. Refused, the lock would stay until it expires (about 90 s) and hold up the chat's next
 * message. Suggested follow-ups, the one LLM call that may end later, come on the result routes.
 */
export const ENDED_GRACE_MS = 60_000;

/** How long an answer is reused: a run makes many calls, and one that just ended may be taken this much longer. */
const CACHE_MS = 30_000;
const cache = new Map<string, { completedAt: number | null; at: number }>();

/** A run's row is written before it starts, so a run without one is over this long after its token was first issued. */
export const NO_ROW_MS = 10 * 60_000;

/** When the session's run finished; null while it runs, undefined when it has no row. */
async function readFinishedAt(sessionId: string): Promise<number | null | undefined> {
  const row = await runAs(servicePrincipal("run-lookup"), () =>
    prisma.agentRun.findUnique({ where: { sessionId }, select: { status: true, completedAt: true } }));
  if (!row) return undefined;
  return row.status !== "running" ? (row.completedAt?.getTime() ?? null) : null;
}

async function finishedAt(sessionId: string): Promise<number | null | undefined> {
  const hit = cache.get(sessionId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.completedAt;
  const completedAt = await readFinishedAt(sessionId);
  cache.delete(sessionId);
  // Not kept: the row may be written in a moment.
  if (completedAt === undefined) return undefined;
  cache.set(sessionId, { completedAt, at: Date.now() });
  if (cache.size > 5000) cache.delete(cache.keys().next().value!);
  return completedAt;
}

const noRowEnded = (issuedAt: number): boolean => Date.now() - issuedAt * 1000 > NO_ROW_MS;

/**
 * True once `run`'s run finished more than the grace ago, or has no row NO_ROW_MS after its first
 * token. A workflow step sent again keeps its session id, and its row the first attempt's finish: a
 * token first issued after that finish is the new attempt's, and still good. Throws when the
 * database can't say.
 */
export async function runEnded(run: Pick<SessionTokenPayload, "sid" | "iat" | "oiat">): Promise<boolean> {
  const completedAt = await finishedAt(run.sid);
  if (completedAt === undefined) return noRowEnded(run.oiat ?? run.iat);
  if (completedAt === null || Date.now() - completedAt < ENDED_GRACE_MS) return false;
  return (run.oiat ?? run.iat) * 1000 <= completedAt;
}

/**
 * Whether the run has finished as of now, with no grace: asked before a pod may start it. A queue
 * can deliver a job again after its result came in. `issuedAt`: when the run's token was first
 * issued (seconds), as a later attempt under the same session id may start.
 */
export async function runFinished(sessionId: string, issuedAt: number): Promise<boolean> {
  const completedAt = await readFinishedAt(sessionId);
  if (completedAt === undefined) return noRowEnded(issuedAt);
  return completedAt !== null && issuedAt * 1000 <= completedAt;
}
