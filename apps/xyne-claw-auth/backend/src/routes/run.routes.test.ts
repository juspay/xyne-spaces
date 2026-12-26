import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

const m = vi.hoisted(() => ({
  resolve: vi.fn(),
  mint: vi.fn((args: { userId: string; sessionId: string }) => `token:${args.userId}:${args.sessionId}`),
  findUser: vi.fn(),
  findRun: vi.fn(),
  startRun: vi.fn(async () => undefined),
  finalize: vi.fn(async () => undefined),
  take: vi.fn(async () => true),
  createMessage: vi.fn(async () => ({ id: "msg-1" })),
  ticket: vi.fn(async () => ({ claimTicket: "t1" })),
  finished: vi.fn(async () => false),
}));

vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../db.js", () => ({ prisma: { user: { findUnique: m.findUser } } }));
vi.mock("../redis.js", () => ({ redisService: {} }));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: { findBySessionId: m.findRun, start: m.startRun, finalize: m.finalize, takeResult: m.take },
  chatMessageRepository: { create: m.createMessage, latestMessageId: vi.fn(async () => null) },
  chatAttachmentRepository: { linkToMessage: vi.fn() },
  agentRepository: {},
}));
vi.mock("../repositories/agentRunRepository.js", () => ({ clawMetricsFields: () => ({}) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn() }));
vi.mock("../lib/start-run.js", () => ({ RECORDING_REF_PREFIX: "rec:", RECORDING_MAX_BYTES: 1 }));
vi.mock("../lib/run-control.js", () => ({ cancelRun: vi.fn() }));
vi.mock("../lib/reveal-answer.js", () => ({ revealAnswerBody: vi.fn() }));
vi.mock("../lib/run-bridge.js", () => ({ isSpacesWebhookProgressUrl: vi.fn() }));
vi.mock("../lib/callable-agent-resolver.js", () => ({ resolveCallableAgentSpecForOrchestratorCall: m.resolve }));
vi.mock("../lib/session-tokens.js", () => ({ mintSessionToken: m.mint, verifySessionToken: vi.fn() }));
vi.mock("../lib/data-plane.js", () => ({
  addRunCredentials: vi.fn(async (_sessionId: string, configs: unknown) => configs),
  claimTicketFor: m.ticket,
  DataPlaneError: class extends Error { constructor(readonly status: number, message: string, readonly reason?: string) { super(message); } },
}));
vi.mock("../lib/run-ended.js", () => ({ runFinished: m.finished }));
vi.mock("../lib/data-plane-reply.js", () => ({ ReplyDelta: {} }));
vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: vi.fn(),
  requireResultToken: () => vi.fn(),
  requireAgentRun: vi.fn(),
  requireAgentRunOrEnded: vi.fn(),
}));

const { internalRunRouter, runRouter } = await import("./run.js");
const { requireAgentRun, requireAgentRunOrEnded } = await import("../middleware/require-auth.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
type Layer = { route?: { path: string; stack: Array<{ handle: Handle }> } };
const routeOf = (router: unknown, path: string) =>
  (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!;

async function call(router: unknown, path: string, req: Record<string, unknown>) {
  const json = vi.fn();
  const status = vi.fn();
  // revealAnswerBody's delivered copy: the body itself (no markers here).
  const res = { json, status, locals: { delivered: req["body"] } } as unknown as Response;
  status.mockReturnValue(res);
  await routeOf(router, path).stack.at(-1)!.handle({ query: {}, params: {}, body: {}, ...req } as unknown as Request, res, vi.fn());
  return { status: status.mock.calls[0]?.[0] ?? 200, body: json.mock.calls[0]?.[0] as Record<string, any> };
}

const session = { userId: "u1", sessionId: "s1", agentSlug: "orch" };

beforeEach(() => vi.clearAllMocks());

describe("GET /internal/callable-agent-spec", () => {
  it("is guarded by the run token, not just the runtime's assertion", () => {
    expect(routeOf(internalRunRouter, "/callable-agent-spec").stack.map((l) => l.handle)).toContain(requireAgentRun);
  });

  it("takes the user and run from the caller's token and ignores the query's", async () => {
    m.resolve.mockResolvedValue({ spec: { slug: "callee", providerConfigs: [] } });
    const out = await call(internalRunRouter, "/callable-agent-spec", {
      query: { caller: "orch", callee: "callee", userId: "victim", sessionId: "someone-elses-run" },
      session,
    });
    expect(out.status).toBe(200);
    expect(m.resolve).toHaveBeenCalledWith(expect.anything(), { callerSlug: "orch", calleeSlug: "callee", userId: "u1" });
    expect(m.mint).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", sessionId: "s1", agentSlug: "callee" }));
    expect(out.body.data.sessionToken).toBe("token:u1:s1");
    // The callee's keys are added to the caller's run (its token), not the query's.
    const { addRunCredentials } = await import("../lib/data-plane.js");
    expect(addRunCredentials).toHaveBeenCalledWith("s1", []);
  });

  it("refuses a caller that isn't the agent the run token is for", async () => {
    m.resolve.mockResolvedValue({ spec: { slug: "callee", providerConfigs: [] } });
    const { addRunCredentials } = await import("../lib/data-plane.js");
    for (const s of [session, { userId: "u1", sessionId: "s1" }]) {
      const out = await call(internalRunRouter, "/callable-agent-spec", { query: { caller: s === session ? "other-orch" : "orch", callee: "callee" }, session: s });
      expect(out.status).toBe(403);
    }
    expect(m.resolve).not.toHaveBeenCalled();
    expect(addRunCredentials).not.toHaveBeenCalled();
    expect(m.mint).not.toHaveBeenCalled();
  });

  it("refuses without a run's user, or with a malformed query", async () => {
    expect((await call(internalRunRouter, "/callable-agent-spec", { query: { caller: "orch", callee: "callee" } })).status).toBe(400);
    expect((await call(internalRunRouter, "/callable-agent-spec", { query: { caller: ["a", "b"], callee: "c" }, session })).status).toBe(400);
    expect(m.mint).not.toHaveBeenCalled();
  });
});

describe("the end of a run, for an agent it called", () => {
  it("gives the callee's token the run's own start, so both end together", async () => {
    m.resolve.mockResolvedValue({ spec: { slug: "callee", providerConfigs: [] } });
    await call(internalRunRouter, "/callable-agent-spec", { query: { caller: "orch", callee: "callee" }, session: { ...session, runIssuedAt: 1234 } });
    expect(m.mint).toHaveBeenCalledWith(expect.objectContaining({ callee: true, runIssuedAt: 1234 }));
  });

  it("takes the callee's finish also after the run ended", () => {
    expect(routeOf(internalRunRouter, "/delegated-run/finish").stack.map((l) => l.handle)).toContain(requireAgentRunOrEnded);
  });
});

describe("POST /internal/delegated-run/start", () => {
  const body = { sessionId: "s1-a2a-t1", agentSlug: "callee", task: "do it", conversationId: "a2a_f1", parentSessionId: "s1" };

  it("is guarded by the run token", () => {
    expect(routeOf(internalRunRouter, "/delegated-run/start").stack.map((l) => l.handle)).toContain(requireAgentRun);
  });

  it("opens the callee's run for the token's user, whatever the body names", async () => {
    m.findUser.mockResolvedValue({ orgId: "org-1" });
    const out = await call(internalRunRouter, "/delegated-run/start", { body: { ...body, userId: "victim" }, session });
    expect(out.status).toBe(200);
    expect(m.findUser).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "u1" } }));
    expect(m.startRun).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s1-a2a-t1", userId: "u1", orgId: "org-1" }));
  });

  it("opens a nested callee under a callee of the same run", async () => {
    m.findUser.mockResolvedValue({ orgId: "org-1" });
    const out = await call(internalRunRouter, "/delegated-run/start", {
      body: { ...body, sessionId: "s1-a2a-t1-a2a-t2", parentSessionId: "s1-a2a-t1" },
      session,
    });
    expect(out.status).toBe(200);
  });

  it("refuses a callee or parent outside the token's run", async () => {
    for (const bad of [{ sessionId: "s2-a2a-t1" }, { parentSessionId: "s2" }, { parentSessionId: "s2-a2a-t1" }]) {
      const out = await call(internalRunRouter, "/delegated-run/start", { body: { ...body, ...bad }, session });
      expect(out.status).toBe(403);
    }
    expect(m.startRun).not.toHaveBeenCalled();
  });

  // Another person's thread is refused by the route's guard (run.acl.test.ts).
  it("refuses a thread that isn't a delegation thread", async () => {
    expect((await call(internalRunRouter, "/delegated-run/start", { body: { ...body, conversationId: "victims-conv" }, session })).status).toBe(400);
    expect(m.createMessage).not.toHaveBeenCalled();
  });

  it("refuses a body missing a field", async () => {
    const out = await call(internalRunRouter, "/delegated-run/start", { body: { ...body, task: "" }, session });
    expect(out.status).toBe(400);
    expect(m.startRun).not.toHaveBeenCalled();
  });
});

describe("POST /internal/delegated-run/finish", () => {
  it("closes only a run of the token's own user", async () => {
    m.findRun.mockResolvedValue({ sessionId: "s1-a2a-t1", userId: "someone-else", conversationId: "c", agentSlug: "a", orgId: "o" });
    const out = await call(internalRunRouter, "/delegated-run/finish", { body: { sessionId: "s1-a2a-t1" }, session });
    expect(out.status).toBe(404);
    expect(m.finalize).not.toHaveBeenCalled();
  });

  it("closes only a callee of the token's own run", async () => {
    m.findRun.mockResolvedValue({ sessionId: "s2", userId: "u1", conversationId: "c", agentSlug: "a", orgId: "o" });
    const out = await call(internalRunRouter, "/delegated-run/finish", { body: { sessionId: "s2" }, session });
    expect(out.status).toBe(404);
    expect(m.findRun).not.toHaveBeenCalled();
    expect(m.finalize).not.toHaveBeenCalled();
  });

  it("closes the run with its answer", async () => {
    m.findRun.mockResolvedValue({ sessionId: "s1-a2a-t1", userId: "u1", conversationId: "c", agentSlug: "a", orgId: "o", status: "running" });
    const out = await call(internalRunRouter, "/delegated-run/finish", { body: { sessionId: "s1-a2a-t1", result: "done" }, session });
    expect(out.status).toBe(200);
    expect(m.createMessage).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", content: "done", role: "assistant" }));
    expect(m.finalize).toHaveBeenCalledWith("s1-a2a-t1", expect.objectContaining({ status: "completed", result: "done" }));
  });

  it.each([["completed", "completed", 0], ["failed", "failed", 0], ["failed", "completed", 1], ["running", "failed", 1]])("closes a %s run with a %s copy %#", async (now, status, times) => {
    m.createMessage.mockClear();
    m.finalize.mockClear();
    m.findRun.mockResolvedValue({ sessionId: "s1-a2a-t1", userId: "u1", conversationId: "c", agentSlug: "a", orgId: "o", status: now });
    expect((await call(internalRunRouter, "/delegated-run/finish", { body: { sessionId: "s1-a2a-t1", result: "done", status }, session })).status).toBe(200);
    expect(m.createMessage).toHaveBeenCalledTimes(times);
    expect(m.finalize).toHaveBeenCalledTimes(times);
  });

  it("refuses an unknown status", async () => {
    const out = await call(internalRunRouter, "/delegated-run/finish", { body: { sessionId: "s1-a2a-t1", status: "exploded" }, session });
    expect(out.status).toBe(400);
  });
});

describe("POST /sessions/:id/result", () => {
  it("writes the answer for the run's own user and conversation, not the body's", async () => {
    m.findRun.mockResolvedValue({ sessionId: "s1", userId: "u1", conversationId: "conv-1", agentSlug: "agent-a", orgId: "o" });
    const out = await call(runRouter, "/sessions/:id/result", {
      params: { id: "s1" },
      body: { status: "completed", result: "hi", userId: "victim", conversationId: "victims-conv", agentSlug: "x" },
    });
    expect(out.status).toBe(200);
    await vi.waitFor(() => expect(m.createMessage).toHaveBeenCalled());
    expect(m.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", conversationId: "conv-1", agentSlug: "agent-a", content: "hi" }),
    );
  });

  it("stores a second copy of a result nowhere", async () => {
    m.createMessage.mockClear();
    m.finalize.mockClear();
    m.take.mockResolvedValueOnce(false);
    m.findRun.mockResolvedValue({ sessionId: "s1", userId: "u1", conversationId: "conv-1", agentSlug: "agent-a", orgId: "o" });
    expect((await call(runRouter, "/sessions/:id/result", { params: { id: "s1" }, body: { status: "completed", result: "hi" } })).status).toBe(200);
    await vi.waitFor(() => expect(m.take).toHaveBeenCalledWith("s1", "completed"));
    await new Promise((r) => setTimeout(r, 20));
    expect(m.createMessage).not.toHaveBeenCalled();
    expect(m.finalize).not.toHaveBeenCalled();
  });

  it("refuses a malformed result", async () => {
    const out = await call(runRouter, "/sessions/:id/result", { params: { id: "s1" }, body: { result: "no status" } });
    expect(out.status).toBe(400);
    expect(m.createMessage).not.toHaveBeenCalled();
  });
});

describe("POST /internal/data-plane/ticket", () => {
  const ask = () => call(internalRunRouter, "/data-plane/ticket", { session: { ...session, runIssuedAt: 1234 } });

  it("gives a run its ticket, and a finished one none", async () => {
    expect(await ask()).toMatchObject({ status: 200, body: { data: { claimTicket: "t1" } } });
    expect(m.finished).toHaveBeenCalledWith("s1", 1234);
    m.ticket.mockClear();
    m.finished.mockResolvedValueOnce(true);
    expect((await ask()).status).toBe(409);
    expect(m.ticket).not.toHaveBeenCalled();
  });

  it("says when a pod still holds the run", async () => {
    const { DataPlaneError } = await import("../lib/data-plane.js");
    m.ticket.mockRejectedValueOnce(new DataPlaneError(409, "held", "lease-held"));
    expect(await ask()).toMatchObject({ status: 409, body: { code: "lease-held" } });
    m.ticket.mockRejectedValueOnce(new DataPlaneError(409, "ended", "run-ended"));
    expect((await ask()).body).not.toHaveProperty("code");
  });

  it("answers 503 when it can't tell", async () => {
    m.finished.mockRejectedValueOnce(new Error("db down"));
    expect((await ask()).status).toBe(503);
  });
});
