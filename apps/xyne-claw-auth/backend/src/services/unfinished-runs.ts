/**
 * Runs whose result never came. claw-auth can be down when a run ends, and the runtime can lose a run:
 * its row, and in a chat the answer's row, would stay "running" for good. Every two minutes one pod
 * looks at the runs that are not run recovery's:
 *
 *   - it finished (the runtime saved its result): the result goes to the run's own callback
 *   - nothing was heard of it for an hour, and nothing holds it: it ends as failed, and the person is
 *     told to send the message again
 *
 * Something holds a run while a runtime pod owns it (or its caller, for a delegated run), it is in the
 * run queue, or a person's device has it (working, or waiting for an approval). A run that asked a question or left an approval card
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
import { isRunInQueue } from "../queue/run-execution-queue.js";
import { hasActiveRunRecovery } from "../queue/run-recovery-worker.js";
import { redisService } from "../redis.js";
import { boundRun } from "../lib/callback-binding.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { RETAKE_RESULT_MS } from "../repositories/agentRunRepository.js";

const log = createLogger("unfinished-runs");
const SWEEP_MS = 2 * 60_000;
const LOCK_KEY = "claw:unfinished-runs:sweep";
const BATCH = 200;
/** A callback or storage that is down is waited out this long. */
const GIVE_UP_MS = 24 * 60 * 60_000;
const MAX_TAKEN = 3;

type Row = Pick<AgentRun, "id" | "sessionId" | "parentSessionId" | "userId" | "orgId" | "agentSlug" | "conversationId" | "workspaceId" | "callbackUrl" | "resultKey" | "startedAt" | "resultTakenAt">;

/** On its person's device: working, waiting there for an approval, or being handed to the server. */
async function onDevice(sessionId: string, now: number): Promise<boolean> {
  return !!(await prisma.localHarnessRun.findFirst({
    where: {
      sessionId,
      OR: [
        { status: { in: ["queued", "claimed", "running", "awaiting_approval"] } },
        // The hand-over takes seconds: after an hour its pod is gone.
        { status: "failing_over", updatedAt: { gt: new Date(now - LOST_IDLE_MS) } },
      ],
    },
    select: { id: true },
  }));
}

/** Something still has it. In this order: a run goes from a device to the queue, and from there to its pod. */
async function isHeld(row: Row, now: number): Promise<boolean> {
  if (await runAs(servicePrincipal("scheduler"), () => onDevice(row.sessionId, now))) return true;
  if ((await hasActiveRunRecovery(row.sessionId)) || (await isRunInQueue(row.sessionId))) return true;
  // A delegated run is worked on inside its caller's.
  const holders = row.parentSessionId ? [row.sessionId, row.parentSessionId] : [row.sessionId];
  if ((await ownedSessions(holders)).size > 0) return true;
  return runAs(servicePrincipal("scheduler"), async () => {
    const rows = await prisma.agentRun.findMany({ where: { sessionId: { in: holders } }, select: { sessionId: true, status: true } });
    const status = (id: string) => rows.find((r) => r.sessionId === id)?.status;
    // Ended meanwhile, or its caller goes on.
    return status(row.sessionId) !== "running" || (!!row.parentSessionId && status(row.parentSessionId) === "running");
  });
}

/** Whether its callback took it: "gone" when there is none, or it refuses this run; "later" when it can't now. */
async function post(row: Row, body: Record<string, unknown>): Promise<"taken" | "gone" | "later"> {
  if (!row.callbackUrl || !isOwnUrl(row.callbackUrl)) return "gone";
  const res = await postRunCallback({ sessionId: row.sessionId, userId: row.userId, agentSlug: row.agentSlug }, row.callbackUrl, body, { timeoutMs: 60_000 })
    .catch((err: unknown) => ({ ok: false, status: errMsg(err) }));
  if (res.ok) return "taken";
  log.warn(`[unfinished-runs] session=${row.sessionId} callback not taken: ${res.status}`);
  return res.status === 403 || res.status === 404 ? "gone" : "later";
}

async function asOwner<T>(row: Row, fn: () => Promise<T>): Promise<T> {
  const principal = isAgentRunUser(row.userId) ? agentPrincipal(row.orgId, row.agentSlug, row.sessionId, row.workspaceId) : await userPrincipal(row.userId, row.orgId);
  return runAs(principal, fn);
}

async function lastSeen(row: Row): Promise<number> {
  const calls = await runAs(servicePrincipal("scheduler"), () => prisma.agentRun.findUnique({ where: { sessionId: row.sessionId }, select: { toolInvocations: true } }));
  return lastActivityAt(row.startedAt, calls?.toolInvocations ?? null);
}

/** The chat message its answer goes in, when its callback is a chat's: recorded for its stream (lib/callback-binding.ts). */
async function chatMessageOf(row: Row): Promise<string | undefined> {
  if (!row.callbackUrl) return undefined;
  const url = new URL(row.callbackUrl);
  const streamId = url.searchParams.get("callbackId") ?? /\/run-stream\/([^/]+)\/callback$/.exec(url.pathname)?.[1];
  const run = streamId ? await boundRun(streamId, row.sessionId) : null;
  return run?.sid === row.sessionId ? run.assistantMessageId : undefined;
}

async function settle(row: Row, now: number): Promise<void> {
  // A pod has just taken its result, and is storing it.
  if (row.resultTakenAt && now - row.resultTakenAt.getTime() < RETAKE_RESULT_MS) return;
  // Before its saved result is read: a run that ends meanwhile saves that first.
  if (await isHeld(row, now)) return;
  const found = await readSavedResult(row.resultKey ?? row.sessionId);
  // A retry finds the result of the attempt it was made for: that one is not this run's.
  const saved = found && (found.sessionId ?? row.sessionId) === row.sessionId ? found : null;
  if (saved ? now - Date.parse(saved.completedAt ?? "") < OWN_DELIVERY_MS : now - (await lastSeen(row)) < LOST_IDLE_MS) return;

  const end = async (why: string) => {
    await asOwner(row, async () => {
      const messageId = await chatMessageOf(row);
      if (messageId) await chatMessageRepository.finishRunning(messageId, saved?.result ? { content: saved.result, status: "completed" } : { content: PLATFORM_TEXT.unfinished, status: "failed" });
      await (saved ? agentRunRepository.endIfRunning(row.sessionId, "completed", saved.result) : agentRunRepository.failIfRunning(row.sessionId, LOST_RUN_ERROR));
    });
    log.info(`[unfinished-runs] session=${row.sessionId} ${saved ? "finished" : "was lost"}: ended (${why})`);
  };
  // Its callback ends the row once it is done. When it was given it often enough and never did, the row is ended here.
  const redis = redisService.getConnection();
  const takenKey = `claw:unfinished-runs:taken:${row.sessionId}`;
  if (Number(await redis.get(takenKey)) >= MAX_TAKEN) return end("its callback never did");

  const answer = await post(row, saved ? savedResultBody(row, saved) : {
    sessionId: row.sessionId,
    userId: row.userId,
    conversationId: row.conversationId,
    agentSlug: row.agentSlug,
    status: "failed",
    error: PLATFORM_TEXT.unfinished,
    lateDelivery: true,
  });
  if (answer === "taken") {
    await redis.incr(takenKey);
    await redis.expire(takenKey, GIVE_UP_MS / 1000);
    return;
  }
  if (answer === "later" && now - (saved ? Date.parse(saved.completedAt ?? "") : row.startedAt.getTime()) < GIVE_UP_MS) return;
  await end(`callback ${answer}`);
}

export async function sweepUnfinishedRuns(now = Date.now()): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const { rows, owned } = await runAs(servicePrincipal("scheduler"), async () => {
      const found: Row[] = await prisma.agentRun.findMany({
        where: { status: "running", startedAt: { lt: new Date(now - OWN_DELIVERY_MS) } },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        select: { id: true, sessionId: true, parentSessionId: true, userId: true, orgId: true, agentSlug: true, conversationId: true, workspaceId: true, callbackUrl: true, resultKey: true, startedAt: true, resultTakenAt: true },
      });
      return { rows: found, owned: await ownedSessions(found.map((r) => r.sessionId)) };
    });
    for (const row of rows) {
      if (closing) return;
      if (owned.has(row.sessionId)) continue;
      try {
        await settle(row, now);
      } catch (err) {
        // The next sweep looks again.
        log.warn(`[unfinished-runs] session=${row.sessionId}: ${errMsg(err)}`);
      }
    }
    if (rows.length < BATCH) return;
    after = rows.at(-1)!.id;
  }
}

let timer: NodeJS.Timeout | undefined;
let sweeping = false;
let closing = false;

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
  closing = true;
  clearInterval(timer);
  timer = undefined;
}
