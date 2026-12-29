import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fetchBodies: [] as Array<Record<string, unknown>>,
  runResponse: { ok: true, body: { success: true, sessionId: "sess-1" } } as {
    ok: boolean;
    body: { success: boolean; sessionId?: string };
  },
  created: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ id: string; data: Record<string, unknown> }>,
  tracked: [] as Array<Record<string, unknown>>,
  closed: [] as string[],
  dispatched: 0,
  rowFails: false,
  lockHeld: 0,
  foreignConversations: [] as string[],
}));

vi.mock("../config.js", () => ({
  CONFIG: { internalUrl: "http://auth.local" },
}));

vi.mock("./run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: { onTask: (marker: string) => Promise<void> }) => {
    state.fetchBodies.push(body);
    // As start-run: the caller's row is written once there is a marker, or the run isn't dispatched.
    try {
      await who.onTask("⟦ref:r_000000000000000000000000⟧");
    } catch {
      return { ok: false, status: 500, error: "Could not start the run" };
    }
    state.dispatched += 1;
    const res = state.runResponse;
    return res.ok && res.body.success && res.body.sessionId
      ? { ok: true, sessionId: res.body.sessionId, task: "⟦ref:r_000000000000000000000000⟧" }
      : { ok: false, status: 500, error: "dispatch failed" };
  }),
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ exists: vi.fn(async () => state.lockHeld) }) },
}));

vi.mock("../repositories/index.js", () => ({
  chatMessageRepository: {
    create: vi.fn(async (data: Record<string, unknown>) => {
      state.created.push(data);
      return { id: "assistant-row-1" };
    }),
    update: vi.fn(async (id: string, data: Record<string, unknown>) => {
      state.updates.push({ id, data });
    }),
    latestMessageId: vi.fn(async () => "fallback-parent"),
  },
  agentRunRepository: {
    start: vi.fn(async (data: Record<string, unknown>) => {
      if (state.rowFails) throw new Error("db down");
      state.tracked.push(data);
    }),
    failIfRunning: vi.fn(async (sessionId: string) => state.closed.push(sessionId)),
  },
}));

vi.mock("./agent-provider-config.js", () => ({
  resolveAgentProviderConfigs: vi.fn(async () => null),
}));

vi.mock("./fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("./callback-binding.js", () => ({ bindRun: vi.fn(async () => undefined) }));
vi.mock("../acl/identity.js", () => ({
  // No org given: the person's own (everyone here is in org-1).
  userPrincipal: async (userId: string, orgId: string | undefined) => ({ kind: "user", userId, ids: [userId], orgId: orgId ?? "org-1" }),
}));
// Who may write the card's conversation (acl/policies/conversation.ts): the tests name it.
vi.mock("../acl/policies/conversation.js", () => ({
  write: vi.fn(async (_p: unknown, id: string) => !state.foreignConversations.includes(id)),
}));

const { dispatchXyneAiContinuationRun } = await import("./xyne-ai-continuation.js");
const { runAs } = await import("../acl/principal.js");
// The card's click: a request acting as the card's person (routes/flow-action.ts).
const dispatch = (input: Parameters<typeof dispatchXyneAiContinuationRun>[0]) =>
  runAs({ kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" }, () => dispatchXyneAiContinuationRun(input));

const BASE = {
  agent: { id: "agent-1", orgId: "org-1" },
  agentSlug: "ask-ai",
  conversationId: "chat-1",
  userId: "user-1",
  orgId: "org-1",
  chatMessageId: "card-row-1",
};

beforeEach(() => {
  state.fetchBodies = [];
  state.created = [];
  state.updates = [];
  state.tracked = [];
  state.closed = [];
  state.dispatched = 0;
  state.rowFails = false;
  state.lockHeld = 0;
  state.foreignConversations = [];
  state.runResponse = { ok: true, body: { success: true, sessionId: "sess-1" } };
});

describe("dispatchXyneAiContinuationRun", () => {
  it("writes nothing and dispatches nothing into a conversation the person may not write", async () => {
    state.foreignConversations = ["chat-1"];
    await dispatch({ ...BASE, prompt: "p", idempotencyKey: "k" });
    expect(state.created).toEqual([]);
    expect(state.fetchBodies).toEqual([]);
  });

  it("says why when it can't continue, instead of only logging", async () => {
    state.foreignConversations = ["chat-1"];
    await expect(dispatch({ ...BASE, prompt: "p", idempotencyKey: "k" }))
      .resolves.toEqual({ started: false, error: expect.stringMatching(/can't be continued/) });
    state.foreignConversations = [];
    // Another person's click, with no signed click on the card: refused as the owner, nothing written.
    const { runAs } = await import("../acl/principal.js");
    const other = { kind: "user" as const, userId: "user-2", ids: ["user-2"], orgId: "org-1" };
    await expect(runAs(other, () => dispatchXyneAiContinuationRun({ ...BASE, prompt: "p", idempotencyKey: "k", ownerCardApproved: true })))
      .resolves.toEqual({ started: false, error: expect.stringMatching(/owner/) });
    expect(state.created).toEqual([]);
    expect(state.fetchBodies).toEqual([]);
  });

  it("another member's verified approval continues as the card's person", async () => {
    const { runAs } = await import("../acl/principal.js");
    const other = { kind: "user" as const, userId: "user-2", ids: ["user-2"], orgId: "org-1" };
    const browser = { deviceSignature: "dev.payload.sig", signed: { message: "msg-1", card: { action: "approve-write", values: {} } } };
    await expect(runAs(other, () => dispatchXyneAiContinuationRun({ ...BASE, prompt: "p", idempotencyKey: "k", browser, ownerCardApproved: true })))
      .resolves.toEqual({ started: true });
    expect(state.created[0]).toMatchObject({ userId: "user-1", orgId: "org-1" });
    expect(state.fetchBodies).toHaveLength(1);
  });

  it("sends the caller's prompt and omits context when there is none (question card)", async () => {
    await dispatch({
      ...BASE,
      prompt: "The user answered your questions. Continue the task based on these answers:\nA: b",
      idempotencyKey: "user_answer_q-1",
    });

    expect(state.fetchBodies).toHaveLength(1);
    const body = state.fetchBodies[0]!;
    expect(body["task"]).toContain("The user answered your questions.");
    // Absent, not undefined: the answer path never sent a context field.
    expect("context" in body).toBe(false);
    expect(body["idempotencyKey"]).toBe("user_answer_q-1");
    expect(body["detached"]).toBe(true);
    expect(body["__persistedByCaller"]).toBe(true);
  });

  it("forwards context as a separate field when the caller supplies it (write card)", async () => {
    await dispatch({
      ...BASE,
      prompt: 'The "spaces-create-ticket" action you requested was approved and executed successfully. Continue the task using its result.',
      context: "Approved tool: spaces-create-ticket\nTool result (DATA...):\nxyneId: PLAT-1",
      idempotencyKey: "write_continue_ticket-proposal-abc",
    });

    const body = state.fetchBodies[0]!;
    expect(body["task"]).toContain("was approved and executed successfully");
    expect(body["context"]).toContain("xyneId: PLAT-1");
    expect(body["idempotencyKey"]).toBe("write_continue_ticket-proposal-abc");
  });

  it("sanitises and caps the idempotency key", async () => {
    await dispatch({
      ...BASE,
      prompt: "continue",
      idempotencyKey: `write_continue_${"x".repeat(200)}/bad key!`,
    });

    const key = state.fetchBodies[0]!["idempotencyKey"] as string;
    expect(key.length).toBeLessThanOrEqual(128);
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("chains the pre-created row onto the card's turn", async () => {
    await dispatch({
      ...BASE,
      prompt: "continue",
      idempotencyKey: "k",
    });

    expect(state.created[0]).toMatchObject({
      conversationId: "chat-1",
      agentSlug: "ask-ai",
      role: "assistant",
      status: "running",
      parentId: "card-row-1",
    });
    expect(state.tracked[0]).toMatchObject({ sessionId: state.fetchBodies[0]!["sessionId"], triggerSource: "chat", conversationId: "chat-1", task: "⟦ref:r_000000000000000000000000⟧" });
  });

  it("binds the stream to the run, with its placeholder, before dispatching it", async () => {
    const { bindRun } = await import("./callback-binding.js");
    const { runFor } = await import("./run-control.js");
    await dispatch({ ...BASE, prompt: "continue", idempotencyKey: "k" });

    const body = state.fetchBodies[0]!;
    const callbackId = new URL(String(body.callbackUrl)).searchParams.get("callbackId");
    expect(bindRun).toHaveBeenCalledWith(callbackId, expect.objectContaining({ sid: body.sessionId, conversationId: "chat-1", assistantMessageId: "assistant-row-1" }));
    expect(vi.mocked(bindRun).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(runFor).mock.invocationCallOrder.at(-1)!);
  });

  it("writes a failure message onto the row when dispatch fails", async () => {
    state.runResponse = { ok: false, body: { success: false } };

    await dispatch({
      ...BASE,
      prompt: "continue",
      idempotencyKey: "k",
    });

    expect(state.updates).toEqual([
      {
        id: "assistant-row-1",
        data: { status: "failed", content: "This run failed. Please try again." },
      },
    ]);
    expect(state.closed).toEqual([state.fetchBodies[0]!["sessionId"]]);
  });

  it("doesn't dispatch a run whose row can't be written, and marks the turn failed", async () => {
    state.rowFails = true;
    expect(await dispatch({ ...BASE, prompt: "continue", idempotencyKey: "k" })).toEqual({ started: false, error: "The agent could not be started again." });
    expect(state.dispatched).toBe(0);
    expect(state.updates).toMatchObject([{ id: "assistant-row-1", data: { status: "failed" } }]);
  });
});
