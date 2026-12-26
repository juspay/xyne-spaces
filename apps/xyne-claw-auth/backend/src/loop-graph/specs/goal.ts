import { activeGoalRepository, type AuditState } from "../../repositories/activeGoalRepository.js";
import { currentPrincipal, isSelf } from "../../acl/principal.js";
import type { GoalTurn } from "../../lib/data-plane.js";
import { judgeGoalViaClaw } from "../../services/goalJudgeClient.js";
import { advanceLoop, passesExhausted, type LoopSpec } from "../engine.js";
import { G4_PAUSED } from "../../lib/http.js";

/*
 * The text of each loop turn after the first is the data plane's (its goal-next, goal-audit and
 * goal-audit-fix templates, ported from what used to live here): a turn continues the run the user
 * approved with their device (`continues`) and carries no task. claw-auth only decides which turn
 * comes next. The templates refer to the exit condition the user set with /goal, in the
 * conversation, rather than quoting it.
 *
 * Audit: fired ONCE after the boss judge first votes done, asking the worker to re-examine its
 * previous output for material errors (wrong numbers, missed items, false claims). If it finds
 * some it writes the literal token `GOAL_REOPEN` and the loop continues with a goal-audit-fix
 * turn; a clean audit terminates. Defends against a confidently-written but wrong output passing
 * the judge (e.g. Euler Dispatch's 2026-05-27 dashboard claimed 58 PRs when reality was 27).
 */

/** While G4 pauses /goal: its judge reads the condition and the turns outside the data plane. */
export const GOAL_PAUSED_NOTICE = "**/goal is paused for now.** Send the task without /goal and the agent answers it in one turn.";

/** Literal token the worker emits in its audit response to indicate it
 *  found material errors and the goal should be reopened for a fix turn. */
const GOAL_REOPEN_TOKEN = "GOAL_REOPEN";

const SESSION_TRACE_DIGEST_MAX_CHARS = 12_000;
const SESSION_TRACE_TURN_MAX_CHARS = 4_000;

function buildSessionTraceDigest(args: {
  priorDigest?: string | null;
  turnNumber: number;
  latestTurnOutput: string;
}): string {
  const latestTurn =
    `--- Turn ${args.turnNumber} ---\n` + args.latestTurnOutput.slice(0, SESSION_TRACE_TURN_MAX_CHARS);
  const combined = [args.priorDigest?.trim(), latestTurn].filter(Boolean).join("\n\n");
  return combined.length > SESSION_TRACE_DIGEST_MAX_CHARS
    ? combined.slice(-SESSION_TRACE_DIGEST_MAX_CHARS)
    : combined;
}

export type RelooperDecision =
  | { kind: "noActiveGoal" }
  | { kind: "terminated"; reason: string; replyToUser: string }
  | { kind: "continue"; nextTurn: GoalTurn; runPayload: Record<string, unknown>; replyToUser: string };

type ActiveGoal = Awaited<ReturnType<typeof activeGoalRepository.recordTurn>>;

export interface GoalLedger {
  goal: ActiveGoal;
  lastTurnResult: string;
  sessionTraceDigest: string;
  attachmentsThisTurn?: Array<{ fileName: string; mimeType: string; sizeBytes: number }>;
  verdict?: { done: boolean; reason: string };
}

type GoalSpec = LoopSpec<GoalLedger, Record<string, never>, RelooperDecision>;

const runPayloadOf = (ledger: GoalLedger) => ledger.goal.runPayload as Record<string, unknown>;
/** The data plane's next turn, with the goal's own limit (it lowers the loop's, plane/loops.rs). */
const nextTurn = (ledger: GoalLedger, turn: GoalTurn["turn"]): GoalTurn => ({ turn, maxTurns: ledger.goal.maxTurns });
const turnLine = (ledger: GoalLedger) => `${ledger.goal.turnCount}/${ledger.goal.maxTurns}`;

async function terminate(ledger: GoalLedger, status: "done" | "failed", reason: string, replyToUser: string) {
  await activeGoalRepository.terminate(ledger.goal.conversationId, status, reason);
  return { output: { kind: "terminated" as const, reason, replyToUser } };
}

async function setAudit(ledger: GoalLedger, auditState: AuditState) {
  await activeGoalRepository.setAuditState(ledger.goal.conversationId, auditState);
}

export const goalLoop: GoalSpec = {
  id: "goal",
  policy: {
    maxPasses: (ledger) => ledger.goal.maxTurns,
    passes: (ledger) => ledger.goal.turnCount,
    onTimeout: "stop",
  },
  nodes: {
    turnLimit: {
      kind: "end",
      run: (ledger) =>
        terminate(
          ledger,
          "failed",
          `max_turns_reached:${ledger.goal.maxTurns}`,
          `**/goal stopped — turn limit (${ledger.goal.maxTurns}) reached.**`,
        ),
    },
    fix: {
      kind: "pass",
      run: async (ledger) => {
        await setAudit(ledger, "done");
        return {
          output: {
            kind: "continue",
            nextTurn: nextTurn(ledger, "goal-audit-fix"),
            runPayload: runPayloadOf(ledger),
            replyToUser: `_Turn ${turnLine(ledger)} — audit flagged issues, fixing_`,
          },
        };
      },
    },
    auditPassed: {
      kind: "end",
      run: async (ledger) => {
        await setAudit(ledger, "done");
        return terminate(ledger, "done", "audit_passed", `**/goal complete — audit verified the result.**`);
      },
    },
    judge: {
      kind: "decide",
      run: async (ledger) => {
        const verdict = await judgeGoalViaClaw({
          condition: ledger.goal.condition,
          lastTurnOutput: ledger.lastTurnResult,
          recentTurnsDigest: ledger.sessionTraceDigest,
          turnCount: ledger.goal.turnCount,
          maxTurns: ledger.goal.maxTurns,
          ...(ledger.attachmentsThisTurn && ledger.attachmentsThisTurn.length > 0
            ? { attachmentsThisTurn: ledger.attachmentsThisTurn }
            : {}),
        }, { userId: ledger.goal.userId, agentSlug: ledger.goal.agentSlug, conversationId: ledger.goal.conversationId, orgId: ledger.goal.orgId });
        return { ledger: { ...ledger, verdict } };
      },
    },
    audit: {
      kind: "pass",
      run: async (ledger) => {
        await setAudit(ledger, "pending");
        return {
          output: {
            kind: "continue",
            nextTurn: nextTurn(ledger, "goal-audit"),
            runPayload: runPayloadOf(ledger),
            replyToUser: `_Turn ${turnLine(ledger)} — judge says done, running audit pass_`,
          },
        };
      },
    },
    met: {
      kind: "end",
      run: (ledger) => {
        const reason = ledger.verdict?.reason ?? "";
        return terminate(ledger, "done", reason, `**/goal complete — ${reason}**`);
      },
    },
    work: {
      kind: "pass",
      run: async (ledger) => ({
        output: {
          kind: "continue",
          nextTurn: nextTurn(ledger, "goal-next"),
          runPayload: runPayloadOf(ledger),
          replyToUser: `_Turn ${turnLine(ledger)} — ${ledger.verdict?.reason ?? ""}_`,
        },
      }),
    },
  },
  edges: [
    { from: "*", on: "turn", to: "turnLimit", label: "turn limit reached", when: (ledger) => passesExhausted(goalLoop.policy, ledger) },
    { from: "audit", on: "turn", to: "fix", label: "audit reopened", when: (ledger) => ledger.lastTurnResult.includes(GOAL_REOPEN_TOKEN) },
    { from: "audit", on: "turn", to: "auditPassed", label: "audit clean" },
    { from: "work", on: "turn", to: "judge", label: "turn finished" },
    { from: "judge", on: "done", to: "audit", label: "met, not yet audited", when: (ledger) => Boolean(ledger.verdict?.done) && ledger.goal.auditState === "none" },
    { from: "judge", on: "done", to: "met", label: "met after audit", when: (ledger) => Boolean(ledger.verdict?.done) },
    { from: "judge", on: "done", to: "work", label: "not met" },
  ],
};

/** Whether the current run is a turn of `goal`: its person's, of its agent. In a shared thread another
 *  member's turn, or another agent's, is not. */
export function isGoalTurn(goal: { userId: string; agentSlug: string }, agentSlug: string | undefined): boolean {
  return goal.agentSlug === agentSlug && isSelf(currentPrincipal(), goal.userId);
}

export async function recordTurnAndDecide(args: {
  conversationId: string;
  /** The agent whose turn finished. */
  agentSlug: string;
  lastTurnResult: string;
  attachmentsThisTurn?: Array<{ fileName: string; mimeType: string; sizeBytes: number }>;
}): Promise<RelooperDecision> {
  const { conversationId, agentSlug, lastTurnResult, attachmentsThisTurn } = args;
  const existing = await activeGoalRepository.findActiveByConversation(conversationId);
  if (!existing || !isGoalTurn(existing, agentSlug)) return { kind: "noActiveGoal" };
  if (G4_PAUSED) {
    await activeGoalRepository.terminate(conversationId, "cancelled", "paused");
    return { kind: "terminated", reason: "paused", replyToUser: GOAL_PAUSED_NOTICE };
  }

  const sessionTraceDigest = buildSessionTraceDigest({
    priorDigest: existing.lastTurnResult,
    turnNumber: existing.turnCount + 1,
    latestTurnOutput: lastTurnResult,
  });
  const goal = await activeGoalRepository.recordTurn(conversationId, lastTurnResult, sessionTraceDigest);
  const step = await advanceLoop(goalLoop, {
    from: goal.auditState === "pending" ? "audit" : "work",
    on: "turn",
    ledger: { goal, lastTurnResult, sessionTraceDigest, ...(attachmentsThisTurn ? { attachmentsThisTurn } : {}) },
    ctx: {},
  });
  if (!step.output) throw new Error(`[goal] loop stopped without a decision for ${conversationId}`);
  return step.output;
}
