/**
 * A card click runs as the person who clicked (actAsClicker), and the guard takes only a person in
 * an org. Each card's own checks are its handler's.
 */
import { randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  // A module whose every export is a mock function (the click paths under test don't use them).
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : ((t as Record<string, unknown>)[k as string] = (() => undefined) as unknown)),
    });
  return {
    stub,
    key: null as Buffer | null,
    orgs: { "user-a": "org-1", "user-b": "org-1", "user-c": "org-2" } as Record<string, string>,
  };
});

vi.mock("../config.js", () => ({
  CONFIG: {
    get actionSigningKey() {
      return (m.key ??= randomBytes(32));
    },
    internalUrl: "http://claw-auth",
    spacesAppUrl: "https://spaces.test",
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (m.orgs[where.id] ? { orgId: m.orgs[where.id] } : null)) },
  },
}));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../middleware/verify-spaces-signature.js", () => ({ verifySpacesSignature: (_q: Request, _s: Response, next: NextFunction) => next() }));
vi.mock("./mcp.js", () => ({
  verifyActionSignature: (payload: Record<string, unknown>, signature: string) => signature === `sig:${JSON.stringify(payload)}`,
  verifyActionSignatureAny: () => false,
}));
vi.mock("../services/goalRelooper.js", () => ({ normalizeGoalCondition: (c: unknown) => (typeof c === "string" && c.trim() ? c.trim() : null) }));
const claimEventJti = vi.hoisted(() => vi.fn());
vi.mock("../lib/spaces-event-replay.js", () => ({ claimEventJti }));
vi.mock("../lib/spaces-delegation.js", () => ({
  EVENT_HEADER: "x-spaces-event",
  FLOW_ACTION_PURPOSE: "flow_action",
  verifySpacesEvent: vi.fn(async () => ({ jti: "j1", purpose: "flow_action", spacesUserId: "user-b", workspaceId: "ws-1" })),
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => m.stub() } }));
for (const path of [
  "../lib/safe-fetch.js", "../lib/run-control.js", "../lib/spaces-request-auth.js",
  "../lib/spaces-agent-client.js", "../repositories/index.js", "../services/twinResponseFeedback.js",
  "../lib/session-context.js", "../mcpgateway/services/execution.js", "../lib/gateway-approval.js", "../lib/agent-widget-binding.js",
  "../lib/message-queue.js", "../lib/callable-agent-resolver.js", "../surfaces/spaces/client.js", "../lib/fast-mode.js",
  "../lib/xyne-ai-continuation.js", "../lib/skill-apply.js", "../lib/artifact-app-apply.js", "../middleware/agent-acl.js",
  "../lib/agent-tools-apply.js", "../lib/conversation-fork.js", "../queue/run-recovery-worker.js", "../queue/scheduled-jobs-queue.js",
  "../lib/spaces-bot.js", "../queue/provider-retry-worker.js", "../lib/twin-approval-delivery.js",
]) {
  vi.doMock(path, () => m.stub());
}

const { flowActionRouter, agentFlowActionRouter } = await import("./flow-action.js");
const { runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;

/** Run POST /action's whole stack (as the runtime's service call), until it answers. */
function click(clicker: string, data: Record<string, unknown>, actionId: string, values: Record<string, unknown> = {}) {
  const layer = (flowActionRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: Handle }> } }> }).stack.find(
    (l) => l.route?.path === "/action",
  )!;
  const handles = layer.route!.stack.map((l) => l.handle);
  const req = {
    method: "POST",
    url: "/action",
    params: {},
    query: {},
    headers: {},
    // runSignature: the browser's signature a run-starting click carries (its shape only; the data plane checks it).
    body: { actionId, values, runSignature: "dev.payload.sig", context: { flowJSON: { data }, messageId: "msg-1", conversationId: "conv-1", userId: clicker } },
  } as unknown as Request;
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let status = 200;
    const res = {
      locals: {},
      status(code: number) {
        status = code;
        return res;
      },
      json(body: unknown) {
        resolve({ status, body });
        return res;
      },
    } as unknown as Response;
    const step = (i: number) => (err?: unknown) => {
      if (err) return reject(err);
      Promise.resolve(handles[i]!(req, res, step(i + 1))).catch(reject);
    };
    runAs(servicePrincipal("xyne-claw"), () => step(0)());
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the click's principal", () => {
  it("refuses a click that names no person", async () => {
    expect((await click("", { actionType: "schedule-approval" }, "schedule-decline")).status).toBe(401);
  });

  it("answers a clicker with no Claw org with the setup notice, not a bare 404", async () => {
    const answer = await click("user-new", { actionType: "schedule-approval" }, "schedule-decline");
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ type: "error", message: expect.stringContaining("not enrolled") });
  });

  it("lets a person in an org through to the card's handler", async () => {
    expect(await click("user-b", { actionType: "none" }, "nothing")).toEqual({ status: 200, body: { type: "ack", message: "Unhandled action: nothing" } });
  });
});

describe("a click token", () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: Handle }> } };
  const verify = (agentFlowActionRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/:appId/action")!.route!.stack[0]!.handle;

  it.each([["replay", 401], ["unavailable", 503]])("whose claim is %s is refused with %i", async (claim, code) => {
    claimEventJti.mockResolvedValue(claim);
    const res = { locals: {}, status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await verify({ params: { appId: "app-1" }, headers: {}, body: { context: { userId: "user-b" } } } as unknown as Request, res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(code);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(next).not.toHaveBeenCalled();
  });
});
