import { createLogger } from "../logger.js";
import { threadRuns } from "../acl/policies/agent-run.js";
import { currentPrincipal } from "../acl/principal.js";
import { agentRunRepository } from "../repositories/index.js";
import { localHarnessRepository } from "../repositories/localHarnessRepository.js";
import { relayResult, requestLocalHarnessInterrupt, TURN_HANDOFF_SUMMARY_FALLBACK } from "./local-harness.js";
import { cancelRun, interruptRun } from "./run-control.js";

const log = createLogger("run-turn-handoff");

export const TURN_HANDOFF_LABEL = "Wrapping up the previous reply first…";
export { TURN_HANDOFF_SUMMARY_FALLBACK };

const HANDOFF_POLL_MS = 500;
const HANDOFF_TIMEOUT_MS = 30_000;

const TURN_CONTROL_COMMAND_RE = /(?:^|\s)\/(?:stop|cancel|clear)\s*$/i;

export function isTurnControlCommand(task: string): boolean {
  const trimmed = task.trim();
  return TURN_CONTROL_COMMAND_RE.test(trimmed) || /^\/(?:stop|cancel|clear)\b/i.test(trimmed);
}

const LIVE_HARNESS_STATUSES = new Set(["claimed", "running"]);

export interface TurnHandoffResult {
  handedOff: boolean;
  reason: string;
}

export interface AwaitTurnHandoffArgs {
  conversationId: string;
  agentSlug: string;
  userId: string;
  /**
   * The session id of the turn being started. REQUIRED, and deliberately not
   * optional: callers write their own AgentRun row at status "running" before
   * they get here, so without it the remote lookup below selects the caller's
   * own run: every turn then waited out the 30s timeout (prod 2026-09-28).
   */
  currentSessionId: string;
  onLabel?: (label: string) => void;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RunActionOutcome {
  ok: boolean;
  /**
   * xyne-claw's own verdict on the session: "interrupt_requested" when it is
   * live on this pod, "forwarded" when another pod owns it, "not_running" when
   * no pod does. `undefined` when the call failed or the body was unreadable —
   * treated as "might still be live", never as proof of death.
   */
  status?: string;
}

async function runAction(
  sessionId: string,
  action: "cancel" | "interrupt-with-reply",
  userId: string,
): Promise<RunActionOutcome> {
  try {
    const res = action === "cancel" ? await cancelRun(sessionId, userId) : await interruptRun(sessionId, userId);
    if (res.status >= 400) {
      log.warn(`[turn-handoff] ${action} rejected session=${sessionId} status=${res.status}`);
      return { ok: false };
    }
    const status = typeof res.body["status"] === "string" ? res.body["status"] : undefined;
    return { ok: true, ...(status ? { status } : {}) };
  } catch (err) {
    log.warn(`[turn-handoff] ${action} failed session=${sessionId}: ${errMsg(err)}`);
    return { ok: false };
  }
}

async function waitForHarnessRun(runId: string): Promise<boolean> {
  const deadline = Date.now() + HANDOFF_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(HANDOFF_POLL_MS);
    const row = await localHarnessRepository.findById(runId).catch(() => null);
    if (!row || !LIVE_HARNESS_STATUSES.has(row.status)) return true;
  }
  return false;
}

async function waitForRemoteRun(sessionId: string): Promise<boolean> {
  const deadline = Date.now() + HANDOFF_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(HANDOFF_POLL_MS);
    // A failed read says nothing about the run: keep waiting.
    const row = await agentRunRepository.findBySessionId(sessionId).catch(() => undefined);
    if (row === null || (row && row.status !== "running")) return true;
  }
  return false;
}

export async function awaitTurnHandoff(args: AwaitTurnHandoffArgs): Promise<TurnHandoffResult> {
  const { conversationId, agentSlug, userId, currentSessionId, onLabel } = args;
  if (!conversationId) return { handedOff: false, reason: "no_conversation" };
  if (!currentSessionId) {
    // Types make this unreachable from TypeScript. Kept as a loud runtime guard
    // because passing nothing here is not a degraded handoff, it is a 30s stall
    // on every turn of the calling surface.
    log.error(
      `[turn-handoff] called without currentSessionId conv=${conversationId} — the caller's own run row can shadow the live one`,
    );
  }

  try {
    const harnessRun = await localHarnessRepository
      .findActiveByConversation(conversationId)
      .catch(() => null);

    if (harnessRun) {
      onLabel?.(TURN_HANDOFF_LABEL);
      await requestLocalHarnessInterrupt(harnessRun.id);
      log.info(`[turn-handoff] interrupt requested harness run=${harnessRun.id} conv=${conversationId}`);
      const settled = await waitForHarnessRun(harnessRun.id);
      if (settled) return { handedOff: true, reason: "local_harness_wrapped_up" };

      log.warn(`[turn-handoff] harness run=${harnessRun.id} did not wrap up in time — cancelling`);
      await localHarnessRepository.cancelRun(harnessRun.id).catch(() => false);
      await relayResult(harnessRun, {
        status: "done",
        text: TURN_HANDOFF_SUMMARY_FALLBACK,
        interrupted: true,
      }).catch(() => undefined);
      return { handedOff: true, reason: "local_harness_timeout" };
    }

    // The runtime session is the thread's, not the sender's: another member's running turn holds it too,
    // so whoever may write here sees that turn while it runs (and loses sight of it once it ends).
    const p = currentPrincipal();
    const opened = p ? await threadRuns(p, conversationId, agentSlug).catch(() => false) : false;
    if (!opened) log.info(`[turn-handoff] only the caller's own running turns are visible conv=${conversationId}`);
    // Newest first, this agent's only: another agent's turn has its own session. The caller's own row,
    // written before this, is left out.
    const running = (await agentRunRepository.listRunningByConversation(conversationId).catch(() => []))
      .filter((r) => r.agentSlug === agentSlug && r.sessionId !== currentSessionId);
    if (running.length === 0) return { handedOff: false, reason: "no_active_run" };

    // xyne-claw is authoritative on whether a session is live; the row is not.
    // A run whose pod died stays at status "running" forever — finalizeOrphanedRun
    // has no sweeper, it only fires from the /stop handler — and polling such a
    // row burns the whole HANDOFF_TIMEOUT_MS to learn nothing. A message sent at the
    // same moment also has a row its session hasn't started yet. So take the newest
    // row whose session really runs.
    let remoteRun: (typeof running)[number] | undefined;
    for (const run of running) {
      const outcome = await runAction(run.sessionId, "interrupt-with-reply", run.userId ?? userId);
      if (outcome.status !== "not_running") {
        remoteRun = run;
        break;
      }
      log.info(`[turn-handoff] session=${run.sessionId} is not running on xyne-claw conv=${conversationId}`);
    }
    if (!remoteRun) return { handedOff: false, reason: "stale_run_row" };

    onLabel?.(TURN_HANDOFF_LABEL);
    log.info(`[turn-handoff] interrupt-with-reply sent session=${remoteRun.sessionId} conv=${conversationId}`);
    const settled = await waitForRemoteRun(remoteRun.sessionId);
    if (settled) return { handedOff: true, reason: "remote_wrapped_up" };

    log.warn(`[turn-handoff] session=${remoteRun.sessionId} did not wrap up in time — cancelling`);
    await runAction(remoteRun.sessionId, "cancel", remoteRun.userId ?? userId);
    return { handedOff: true, reason: "remote_timeout" };
  } catch (err) {
    log.warn(`[turn-handoff] failed conv=${conversationId}: ${errMsg(err)}`);
    return { handedOff: false, reason: "error" };
  }
}
