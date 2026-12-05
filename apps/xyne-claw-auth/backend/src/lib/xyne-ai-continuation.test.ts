import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./internal-call.js", () => ({ serviceCallsConfigured: () => true, runtimeAuthHeaders: (method: string) => ({ "x-service-assertion": `test:xyne-claw:${method}` }), selfAuthHeaders: (method: string, _url: string, user?: { userId?: string }) => ({ "x-service-assertion": `test:xyne-claw-auth:${method}`, ...(user?.userId ? { "x-session-token": `run:${user.userId}` } : {}) }), selfCallRunToken: (u: { userId: string }) => `run:${u.userId}` }));

const state = vi.hoisted(() => ({
  /** Bodies handed to the dispatch boundary — this used to intercept fetch. */
  dispatchBodies: [] as Array<Record<string, unknown>>,
  /** Actors handed with them, so the tests can see identity left the body. */
  dispatchActors: [] as Array<Record<string, unknown>>,
  runResponse: { ok: true, sessionId: "sess-1" } as
    | { ok: true; sessionId: string }
    | { ok: false; status: number; error: string },
  created: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ id: string; data: Record<string, unknown> }>,
  tracked: [] as Array<Record<string, unknown>>,
  lockHeld: 0,
}));

vi.mock("../surfaces/spaces/dispatch.js", () => ({
  dispatchSpacesRun: vi.fn(async (input: { actor: Record<string, unknown>; body: Record<string, unknown> }) => {
    state.dispatchBodies.push(input.body);
    state.dispatchActors.push(input.actor);
    return state.runResponse;
  }),
}));

vi.mock("../config.js", () => ({
  CONFIG: { internalUrl: "http://auth.local" },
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
      state.tracked.push(data);
    }),
  },
}));

vi.mock("./agent-provider-config.js", () => ({
  resolveAgentProviderConfigs: vi.fn(async () => null),
}));

vi.mock("./fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));

const { dispatchXyneAiContinuationRun } = await import("./xyne-ai-continuation.js");

const BASE = {
  agent: { id: "agent-1", orgId: "org-1" },
  agentSlug: "ask-ai",
  conversationId: "chat-1",
  userId: "user-1",
  orgId: "org-1",
  chatMessageId: "card-row-1",
};

beforeEach(() => {
  state.dispatchBodies = [];
  state.dispatchActors = [];
  state.created = [];
  state.updates = [];
  state.tracked = [];
  state.lockHeld = 0;
  state.runResponse = { ok: true, sessionId: "sess-1" };
});

describe("dispatchXyneAiContinuationRun", () => {
  it("sends the caller's prompt and omits context when there is none (question card)", async () => {
    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: "The user answered your questions. Continue the task based on these answers:\nA: b",
      idempotencyKey: "user_answer_q-1",
      failureMessage: "Could not continue after your answers.",
    });

    expect(state.dispatchBodies).toHaveLength(1);
    const body = state.dispatchBodies[0]!;
    expect(body["task"]).toContain("The user answered your questions.");
    // Absent, not undefined: the answer path never sent a context field.
    expect("context" in body).toBe(false);
    expect(body["idempotencyKey"]).toBe("user_answer_q-1");
    expect(body["detached"]).toBe(true);
    expect(body["__persistedByCaller"]).toBe(true);
  });

  it("forwards context as a separate field when the caller supplies it (write card)", async () => {
    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: 'The "spaces-create-ticket" action you requested was approved and executed successfully. Continue the task using its result.',
      context: "Approved tool: spaces-create-ticket\nTool result (DATA...):\nxyneId: PLAT-1",
      idempotencyKey: "write_continue_ticket-proposal-abc",
      failureMessage: "Could not continue after spaces-create-ticket.",
    });

    const body = state.dispatchBodies[0]!;
    expect(body["task"]).toContain("was approved and executed successfully");
    expect(body["context"]).toContain("xyneId: PLAT-1");
    expect(body["idempotencyKey"]).toBe("write_continue_ticket-proposal-abc");
  });

  it("sanitises and caps the idempotency key", async () => {
    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: "continue",
      idempotencyKey: `write_continue_${"x".repeat(200)}/bad key!`,
      failureMessage: "failed",
    });

    const key = state.dispatchBodies[0]!["idempotencyKey"] as string;
    expect(key.length).toBeLessThanOrEqual(128);
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("chains the pre-created row onto the card's turn", async () => {
    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: "continue",
      idempotencyKey: "k",
      failureMessage: "failed",
    });

    expect(state.created[0]).toMatchObject({
      conversationId: "chat-1",
      agentSlug: "ask-ai",
      role: "assistant",
      status: "running",
      parentId: "card-row-1",
    });
    expect(state.tracked[0]).toMatchObject({ sessionId: "sess-1", conversationId: "chat-1" });
  });

  it("passes identity as the actor and keeps it out of the body", async () => {
    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: "continue",
      idempotencyKey: "k",
      failureMessage: "failed",
    });

    // The card's baked target id, gated by the route before we are reached.
    expect(state.dispatchActors[0]).toEqual({
      kind: "aiCardContinuation",
      userId: "user-1",
      agentSlug: "ask-ai",
    });
    // No orgId on the actor: the agent lookup must keep resolving from the
    // owner's record, as the header-less HTTP call did.
    expect(state.dispatchActors[0]!["orgId"]).toBeUndefined();
    const body = state.dispatchBodies[0]!;
    for (const field of ["userId", "orgId"]) {
      expect(field in body, `${field} must not be in the dispatch body`).toBe(false);
    }
    // orgId still reaches the rows it always did.
    expect(state.created[0]).toMatchObject({ orgId: "org-1", userId: "user-1" });
    expect(state.tracked[0]).toMatchObject({ orgId: "org-1", userId: "user-1", triggerSource: "chat" });
  });

  it("writes the caller's failure message onto the row when dispatch fails", async () => {
    state.runResponse = { ok: false, status: 500, error: "dispatch refused" };

    await dispatchXyneAiContinuationRun({
      ...BASE,
      prompt: "continue",
      idempotencyKey: "k",
      failureMessage: "Could not continue after spaces-create-ticket.",
    });

    expect(state.updates).toEqual([
      {
        id: "assistant-row-1",
        data: { status: "failed", content: "Could not continue after spaces-create-ticket." },
      },
    ]);
    expect(state.tracked).toHaveLength(0);
  });
});
