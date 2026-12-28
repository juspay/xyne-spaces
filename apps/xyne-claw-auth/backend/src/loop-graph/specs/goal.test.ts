import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  goal: null as Record<string, unknown> | null,
  verdict: { done: false, reason: "keep going" },
  calls: [] as string[],
  paused: false,
}));

vi.mock("../../repositories/activeGoalRepository.js", () => ({
  activeGoalRepository: {
    findActiveByConversation: vi.fn(async () => state.goal),
    recordTurn: vi.fn(async (_c: string, turnOutput: string) => {
      state.calls.push("recordTurn");
      return { ...state.goal, turnCount: (state.goal!["turnCount"] as number) + 1, lastTurnResult: turnOutput };
    }),
    terminate: vi.fn(async (_c: string, status: string, reason: string) => { state.calls.push(`terminate:${status}:${reason}`); }),
    setAuditState: vi.fn(async (_c: string, s: string) => { state.calls.push(`audit:${s}`); }),
  },
}));
vi.mock("../../services/goalJudgeClient.js", () => ({
  judgeGoalViaClaw: vi.fn(async () => { state.calls.push("judge"); return state.verdict; }),
}));
vi.mock("../../lib/http.js", () => ({ get G4_PAUSED() { return state.paused; } }));
vi.mock("../../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { recordTurnAndDecide, goalLoop } = await import("./goal.js");
const { validateLoopSpec } = await import("../engine.js");
const { runAs } = await import("../../acl/principal.js");

const goal = (overrides: Record<string, unknown> = {}) => ({
  conversationId: "conv",
  userId: "a",
  agentSlug: "helper",
  condition: "ship it",
  turnCount: 1,
  maxTurns: 5,
  auditState: "none",
  lastTurnResult: null,
  runPayload: { agentSlug: "a" },
  ...overrides,
});
/** The turn of `userId`'s run of `agentSlug` finished (the result callback runs as that run). */
const decide = (lastTurnResult = "worked", userId = "a", agentSlug = "helper") =>
  runAs({ kind: "run", userId, ids: [userId], orgId: "org-1", sessionId: "s", agentSlug }, () =>
    recordTurnAndDecide({ conversationId: "conv", agentSlug, lastTurnResult }));

beforeEach(() => {
  state.goal = goal();
  state.verdict = { done: false, reason: "keep going" };
  state.calls = [];
  state.paused = false;
});

describe("goal loop spec", () => {
  it("is a valid graph", () => {
    expect(validateLoopSpec(goalLoop as never)).toEqual([]);
  });
});

describe("recordTurnAndDecide", () => {
  it("does nothing without an active goal", async () => {
    state.goal = null;
    expect(await decide()).toEqual({ kind: "noActiveGoal" });
  });

  it("isn't moved by a teammate's turn in the thread, nor by another agent's", async () => {
    expect(await decide("B's answer", "b")).toEqual({ kind: "noActiveGoal" });
    expect(await decide("other agent", "a", "other")).toEqual({ kind: "noActiveGoal" });
    expect(state.calls).toEqual([]);
  });

  it("while /goal is paused, ends the goal with the notice: no turn recorded, no judge", async () => {
    state.paused = true;
    expect(await decide()).toMatchObject({ kind: "terminated", reason: "paused", replyToUser: expect.stringContaining("/goal is paused") });
    expect(state.calls).toEqual(["terminate:cancelled:paused"]);
  });

  it("continues with the next turn while the judge says not met", async () => {
    const decision = await decide();
    expect(decision).toMatchObject({ kind: "continue", runPayload: { agentSlug: "a" }, replyToUser: "_Turn 2/5 — keep going_" });
    expect(decision.kind === "continue" && decision.nextTurn).toEqual({ turn: "goal-next", maxTurns: 5 });
    expect(state.calls).toEqual(["recordTurn", "judge"]);
  });

  it("stops at the turn limit before asking the judge, even mid-audit", async () => {
    state.goal = goal({ turnCount: 4, auditState: "pending" });
    expect(await decide()).toEqual({ kind: "terminated", reason: "max_turns_reached:5", replyToUser: "**/goal stopped — turn limit (5) reached.**" });
    expect(state.calls).toEqual(["recordTurn", "terminate:failed:max_turns_reached:5"]);
  });

  it("runs one audit pass on the first done vote", async () => {
    state.verdict = { done: true, reason: "met" };
    const decision = await decide();
    expect(decision).toMatchObject({ kind: "continue", replyToUser: "_Turn 2/5 — judge says done, running audit pass_" });
    expect(decision.kind === "continue" && decision.nextTurn).toEqual({ turn: "goal-audit", maxTurns: 5 });
    expect(state.calls).toEqual(["recordTurn", "judge", "audit:pending"]);
  });

  it("ends cleanly when the audit finds nothing", async () => {
    state.goal = goal({ auditState: "pending" });
    expect(await decide("all numbers re-checked")).toEqual({ kind: "terminated", reason: "audit_passed", replyToUser: "**/goal complete — audit verified the result.**" });
    expect(state.calls).toEqual(["recordTurn", "audit:done", "terminate:done:audit_passed"]);
  });

  it("reopens for a fix turn when the audit flags GOAL_REOPEN", async () => {
    state.goal = goal({ auditState: "pending" });
    const decision = await decide("GOAL_REOPEN: count was 27 not 58");
    expect(decision).toMatchObject({ kind: "continue", replyToUser: "_Turn 2/5 — audit flagged issues, fixing_" });
    expect(decision.kind === "continue" && decision.nextTurn).toEqual({ turn: "goal-audit-fix", maxTurns: 5 });
    expect(state.calls).toEqual(["recordTurn", "audit:done"]);
  });

  it("terminates without a second audit once already audited", async () => {
    state.goal = goal({ auditState: "done" });
    state.verdict = { done: true, reason: "all PRs merged" };
    expect(await decide()).toEqual({ kind: "terminated", reason: "all PRs merged", replyToUser: "**/goal complete — all PRs merged**" });
    expect(state.calls).toEqual(["recordTurn", "judge", "terminate:done:all PRs merged"]);
  });
});
