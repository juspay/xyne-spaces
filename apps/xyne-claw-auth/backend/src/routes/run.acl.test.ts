/**
 * Who may call the run routes (acl/guard.ts on routes/run.ts): A owns, B is another person in
 * A's org, C is in another org. A refusal is a 404 and the handler never runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { GUARDED } from "../acl/guard.js";
import { runAs, type Principal } from "../acl/principal.js";

const m = vi.hoisted(() => ({
  resolve: vi.fn(),
  conversations: [] as Array<{ id: string; ownerUserId: string; orgId: string; kind: string }>,
  runs: [] as Array<{ sessionId: string; userId: string; orgId: string }>,
}));

vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => {
  // The policy's owner lookup (the row of that id, in that org, owned by one of the ids), or
  // whether anyone holds the id at all.
  type OwnerWhere = { id: string; orgId?: string; ownerUserId?: { in: string[] } };
  // findUnique (by id alone) answers whoever holds it.
  const owned = (where: OwnerWhere) =>
    m.conversations.find((c) => c.id === where.id && (!where.orgId || c.orgId === where.orgId) && (!where.ownerUserId || where.ownerUserId.in.includes(c.ownerUserId))) ?? null;
  return {
    prisma: {
      conversation: {
        createMany: vi.fn(async ({ data }: { data: Array<{ id: string; ownerUserId: string; orgId: string; kind: string }> }) => {
          let count = 0;
          for (const row of data) if (!m.conversations.some((c) => c.id === row.id)) (m.conversations.push(row), count++);
          return { count };
        }),
        findFirst: vi.fn(async ({ where }: { where: OwnerWhere }) => owned(where)),
        findUnique: vi.fn(async ({ where }: { where: OwnerWhere }) => owned(where)),
      },
      agentRun: {
        findFirst: vi.fn(async ({ where }: { where: { sessionId: string; userId: { in: string[] }; orgId: string } }) =>
          m.runs.find((r) => r.sessionId === where.sessionId && where.userId.in.includes(r.userId) && r.orgId === where.orgId) ?? null),
      },
    },
  };
});
vi.mock("../redis.js", () => ({ redisService: {} }));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: {}, chatMessageRepository: {}, chatAttachmentRepository: {}, agentRepository: {} }));
vi.mock("../repositories/agentRunRepository.js", () => ({ clawMetricsFields: () => ({}) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn() }));
vi.mock("../lib/start-run.js", () => ({ RECORDING_REF_PREFIX: "rec:", RECORDING_MAX_BYTES: 1 }));
vi.mock("../lib/run-control.js", () => ({ cancelRun: vi.fn() }));
vi.mock("../lib/reveal-answer.js", () => ({ revealAnswerBody: vi.fn(), openSealedBody: vi.fn() }));
vi.mock("../lib/run-bridge.js", () => ({ isSpacesWebhookProgressUrl: vi.fn() }));
vi.mock("../lib/callable-agent-resolver.js", () => ({ resolveCallableAgentSpecForOrchestratorCall: m.resolve }));
vi.mock("../lib/session-tokens.js", () => ({ mintSessionToken: vi.fn(), verifySessionToken: vi.fn() }));
vi.mock("../lib/data-plane.js", () => ({ addRunCredentials: vi.fn() }));
vi.mock("../lib/data-plane-reply.js", () => ({ ReplyDelta: {} }));
vi.mock("../middleware/require-auth.js", () => ({ requireAuth: vi.fn(), requireResultToken: () => vi.fn(), requireAgentRun: vi.fn(), requireAgentRunOrEnded: vi.fn() }));

const { internalRunRouter, runRouter } = await import("./run.js");

type Handle = ((req: Request, res: Response, next: NextFunction) => unknown) & { [GUARDED]?: unknown };
type Layer = { route?: { path: string; stack: Array<{ handle: Handle }> } };

/** Run the route's guard as `p`; whether it let the request through, and the status otherwise. */
async function guarded(router: unknown, path: string, p: Principal, req: Record<string, unknown>) {
  const route = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!.route!;
  const guard = route.stack.find((l) => l.handle[GUARDED])!.handle;
  const status = vi.fn();
  const res = { status, json: vi.fn() } as unknown as Response;
  status.mockReturnValue(res);
  const next = vi.fn();
  await runAs(p, () => guard({ params: {}, query: {}, body: {}, method: "POST", url: path, ...req } as unknown as Request, res, next));
  return { passed: next.mock.calls.length === 1 && next.mock.calls[0]!.length === 0, status: status.mock.calls[0]?.[0] };
}

const run = (userId: string, orgId: string): Principal => ({ kind: "run", userId, ids: [userId], orgId, sessionId: "s1", agentSlug: "orch" });
const user = (userId: string, orgId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = { run: run("user-a", "org-1"), user: user("user-a", "org-1") };
const B = { run: run("user-b", "org-1"), user: user("user-b", "org-1") };
const C = { run: run("user-c", "org-2"), user: user("user-c", "org-2") };

beforeEach(() => {
  vi.clearAllMocks();
  m.conversations = [{ id: "a2a_a", ownerUserId: "user-a", orgId: "org-1", kind: "a2a" }];
  m.runs = [{ sessionId: "run-a", userId: "user-a", orgId: "org-1" }];
  m.resolve.mockResolvedValue({ spec: { slug: "callee" }, callerOrgId: "org-1" });
});

describe("POST /internal/delegated-run/start", () => {
  const body = { sessionId: "s1-a2a-t1", agentSlug: "callee", task: "do it", conversationId: "a2a_a", parentSessionId: "s1" };

  it("lets the run open its own delegation thread", async () => {
    expect((await guarded(internalRunRouter, "/delegated-run/start", A.run, { body })).passed).toBe(true);
    expect(m.resolve).toHaveBeenCalledWith(expect.anything(), { callerSlug: "orch", calleeSlug: "callee", userId: "user-a" });
  });

  it("refuses another person's thread, in the same org or another, and claims nothing", async () => {
    for (const p of [B.run, C.run]) {
      expect(await guarded(internalRunRouter, "/delegated-run/start", p, { body })).toEqual({ passed: false, status: 404 });
    }
    expect(m.conversations).toEqual([{ id: "a2a_a", ownerUserId: "user-a", orgId: "org-1", kind: "a2a" }]);
  });

  it("refuses an agent the running agent may not call", async () => {
    m.resolve.mockResolvedValue({ error: "Callee is not visible to the running user", status: 403 });
    expect(await guarded(internalRunRouter, "/delegated-run/start", A.run, { body: { ...body, agentSlug: "someone-elses-private" } }))
      .toEqual({ passed: false, status: 404 });
  });

  it("takes the token's own agent without a lookup", async () => {
    expect((await guarded(internalRunRouter, "/delegated-run/start", A.run, { body: { ...body, agentSlug: "orch" } })).passed).toBe(true);
    expect(m.resolve).not.toHaveBeenCalled();
  });

  it("refuses a person or a service: only a run starts a delegation", async () => {
    expect((await guarded(internalRunRouter, "/delegated-run/start", A.user, { body })).status).toBe(403);
    expect((await guarded(internalRunRouter, "/delegated-run/start", { kind: "service", name: "xyne-claw" }, { body })).status).toBe(403);
  });
});

describe("POST /internal/run/:sessionId/cancel", () => {
  it("lets the run's owner cancel it", async () => {
    expect((await guarded(internalRunRouter, "/run/:sessionId/cancel", A.user, { params: { sessionId: "run-a" } })).passed).toBe(true);
  });

  it("refuses another person, in the same org or another, before the runtime is told", async () => {
    const { cancelRun } = await import("../lib/run-control.js");
    for (const p of [B.user, C.user]) {
      expect(await guarded(internalRunRouter, "/run/:sessionId/cancel", p, { params: { sessionId: "run-a" } })).toEqual({ passed: false, status: 404 });
    }
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it("refuses a service naming no person", async () => {
    expect((await guarded(internalRunRouter, "/run/:sessionId/cancel", { kind: "service", name: "xyne-spaces" }, { params: { sessionId: "run-a" } })).status).toBe(403);
  });
});

describe("POST /sessions/:id/result", () => {
  it("takes only the token's own session", async () => {
    expect((await guarded(runRouter, "/sessions/:id/result", A.run, { params: { id: "s1" } })).passed).toBe(true);
    expect(await guarded(runRouter, "/sessions/:id/result", A.run, { params: { id: "s2" } })).toEqual({ passed: false, status: 404 });
  });
});
