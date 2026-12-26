/**
 * Runs whose result never came. claw-auth can be down when a run ends, and the runtime can lose a run:
 * its row, and in a chat the answer's row, would stay "running" for good. Every two minutes one pod
 * looks at the runs that are not run recovery's:
 *
 *   - it finished (the runtime saved its result): the result goes to the run's own callback
 *   - nothing was heard of it for an hour, and nothing holds it: it ends as failed, and the person is
 *     told to send the message again
 *
 * Something holds a run while a runtime pod owns it, it waits in the run queue, or a person's device
 * has it (working, or waiting for an approval). A run that asked a question or left an approval card
 * has ended already.
 */
import type { AgentRun } from "@prisma/client";
import { runAs } from "../acl/principal.js";
import { agentPrincipal, servicePrincipal, userPrincipal } from "../acl/identity.js";
import { prisma } from "../db.js";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { lastActivityAt, LOST_IDLE_MS, LOST_RUN_ERROR, ownedSessions } from "../lib/agent-run-health.js";
import { errMsg } from "../lib/errors.js";
import { isOwnUrl, postRunCallback } from "../lib/internal-service-auth.js";
import { OWN_DELIVERY_MS, readSavedResult, savedResultBody } from "../lib/saved-result.js";
import { PLATFORM_TEXT } from "../lib/transit.js";
import { createLogger } from "../logger.js";
import { isRunWaitingInQueue } from "../queue/run-execution-queue.js";
import { hasActiveRunRecovery } from "../queue/run-recovery-worker.js";
import { redisService } from "../redis.js";
import { agentRunRepository } from "../repositories/index.js";

const log = createLogger("unfinished-runs");
const SWEEP_MS = 2 * 60_000;
const LOCK_KEY = "claw:unfinished-runs:sweep";
const BATCH = 200;

type Row = Pick<AgentRun, "id" | "sessionId" | "userId" | "orgId" | "agentSlug" | "conversationId" | "workspaceId" | "callbackUrl" | "startedAt" | "toolInvocations">;

/** On its person's device: working, or waiting there for an approval. */
async function onDevice(sessionIds: string[]): Promise<Set<string>> {
  const rows = await prisma.localHarnessRun.findMany({
    where: { sessionId: { in: sessionIds }, status: { in: ["queued", "claimed", "running", "awaiting_approval"] } },
    select: { sessionId: true },
  });
  return new Set(rows.map((r) => r.sessionId));
}

async function post(row: Row, body: Record<string, unknown>): Promise<boolean> {
  if (!row.callbackUrl || !isOwnUrl(row.callbackUrl)) return false;
  const res = await postRunCallback({ sessionId: row.sessionId, userId: row.userId, agentSlug: row.agentSlug }, row.callbackUrl, body, { timeoutMs: 60_000 })
    .catch((err: unknown) => ({ ok: false, status: errMsg(err) }));
  if (!res.ok) log.warn(`[unfinished-runs] session=${row.sessionId} callback not taken: ${res.status}`);
  return res.ok;
}

async function settle(row: Row, now: number): Promise<void> {
  const saved = await readSavedResult(row.sessionId);
  // A retry finds the result of the attempt it was made for: that one is not this run's.
  if (saved && (saved.sessionId ?? row.sessionId) === row.sessionId) {
    if (now - Date.parse(saved.completedAt ?? "") < OWN_DELIVERY_MS) return;
    if (await post(row, savedResultBody(row, saved))) {
      log.info(`[unfinished-runs] session=${row.sessionId} finished: its saved result was delivered`);
      return;
    }
  }
  if (now - lastActivityAt(row.startedAt, row.toolInvocations) < LOST_IDLE_MS) return;
  const told = await post(row, { sessionId: row.sessionId, userId: row.userId, conversationId: row.conversationId, agentSlug: row.agentSlug, status: "failed", error: PLATFORM_TEXT.unfinished });
  // Also when it was told: whatever becomes of that callback, the next sweep doesn't say it again.
  const principal = isAgentRunUser(row.userId) ? agentPrincipal(row.orgId, row.agentSlug, row.sessionId, row.workspaceId) : await userPrincipal(row.userId, row.orgId);
  await runAs(principal, () => agentRunRepository.failIfRunning(row.sessionId, LOST_RUN_ERROR));
  log.info(`[unfinished-runs] session=${row.sessionId} was lost: ended (told=${told})`);
}

export async function sweepUnfinishedRuns(now = Date.now()): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const { rows, held } = await runAs(servicePrincipal("scheduler"), async () => {
      const found: Row[] = await prisma.agentRun.findMany({
        where: { status: "running", startedAt: { lt: new Date(now - OWN_DELIVERY_MS) } },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        select: { id: true, sessionId: true, userId: true, orgId: true, agentSlug: true, conversationId: true, workspaceId: true, callbackUrl: true, startedAt: true, toolInvocations: true },
      });
      const ids = found.map((r) => r.sessionId);
      return { rows: found, held: new Set([...(await ownedSessions(ids)), ...(ids.length ? await onDevice(ids) : [])]) };
    });
    for (const row of rows) {
      if (held.has(row.sessionId)) continue;
      try {
        if ((await hasActiveRunRecovery(row.sessionId)) || (await isRunWaitingInQueue(row.sessionId))) continue;
        await settle(row, now);
      } catch (err) {
        log.warn(`[unfinished-runs] session=${row.sessionId}: ${errMsg(err)}`);
      }
    }
    if (rows.length < BATCH) return;
    after = rows.at(-1)!.id;
  }
}

let timer: NodeJS.Timeout | undefined;
let sweeping = false;

async function tick(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    // One pod per round; two at once would only offer a result twice, which is taken once.
    if ((await redisService.getConnection().set(LOCK_KEY, "1", "PX", SWEEP_MS - 10_000, "NX")) === "OK") await sweepUnfinishedRuns();
  } catch (err) {
    log.warn(`[unfinished-runs] sweep failed: ${errMsg(err)}`);
  } finally {
    sweeping = false;
  }
}

export function initUnfinishedRunSweep(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), SWEEP_MS);
  timer.unref();
}

export function closeUnfinishedRunSweep(): void {
  clearInterval(timer);
  timer = undefined;
}
