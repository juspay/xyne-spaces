/**
 * Card clicks act only on what the card's own person owns, and only on a card claw-auth signed.
 * User A (org-1) owns the job / retry / proposal; user B (same org) and user C (org-2) click A's
 * cards, or cards edited to point elsewhere, and get nothing done.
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
    jobs: new Map<string, { id: string; userId: string; status: string; type: string; agentSlug: string; task: string }>(),
    jobUpdate: vi.fn(),
    agentFindFirst: vi.fn(),
    retryNow: vi.fn(),
    cancelRetry: vi.fn(),
    deliver: vi.fn(),
    agentFindMany: vi.fn(async () => [] as unknown[]),
    claims: new Set<string>(),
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
    scheduledJob: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => m.jobs.get(where.id) ?? null),
      update: m.jobUpdate,
    },
    agent: { findFirst: m.agentFindFirst, findMany: m.agentFindMany },
  },
}));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../middleware/verify-spaces-signature.js", () => ({ verifySpacesSignature: (_q: Request, _s: Response, next: NextFunction) => next() }));
vi.mock("../queue/provider-retry-worker.js", () => ({ retryNowByToken: m.retryNow, cancelRetryByToken: m.cancelRetry }));
vi.mock("../lib/twin-approval-delivery.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/twin-approval-delivery.js")>();
  return { twinDeliveryContextFromFlowData: real.twinDeliveryContextFromFlowData, executeTwinApprovalDelivery: m.deliver };
});
vi.mock("./mcp.js", () => ({
  agentCallPayload: (card: Record<string, unknown>) => ({ actionType: "agent-call", ...card }),
  verifyActionSignature: (payload: Record<string, unknown>, signature: string) => signature === `sig:${JSON.stringify(payload)}`,
  verifyActionSignatureAny: () => false,
}));
vi.mock("../services/goalRelooper.js", () => ({ normalizeGoalCondition: (c: unknown) => (typeof c === "string" && c.trim() ? c.trim() : null) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: vi.fn(async (key: string, ...args: unknown[]) => (args.includes("NX") && m.claims.has(key) ? null : (m.claims.add(key), "OK"))),
      del: vi.fn(async (key: string) => Number(m.claims.delete(key))),
      get: vi.fn(async () => null),
    }),
  },
}));
for (const path of [
  "../lib/safe-fetch.js", "../lib/run-control.js", "../lib/spaces-delegation.js", "../lib/spaces-request-auth.js",
  "../lib/spaces-event-replay.js", "../lib/spaces-agent-client.js", "../repositories/index.js", "../services/twinResponseFeedback.js",
  "../lib/session-context.js", "../mcpgateway/services/execution.js", "../lib/gateway-approval.js", "../lib/agent-widget-binding.js",
  "../lib/message-queue.js", "../lib/callable-agent-resolver.js", "../surfaces/spaces/client.js", "../lib/fast-mode.js",
  "../lib/xyne-ai-continuation.js", "../lib/skill-apply.js", "../lib/artifact-app-apply.js", "../middleware/agent-acl.js",
  "../lib/agent-tools-apply.js", "../lib/conversation-fork.js", "../queue/run-recovery-worker.js", "../queue/scheduled-jobs-queue.js",
  "../lib/spaces-bot.js",
]) {
  vi.doMock(path, () => m.stub());
}

const { flowActionRouter } = await import("./flow-action.js");
const { sealCard } = await import("../lib/card-signing.js");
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

/** Whether the click went on to rewrite the card (its first step looks up the agent's bot). */
const cardTouched = () => m.agentFindFirst.mock.calls.length + m.agentFindMany.mock.calls.length > 0;

beforeEach(() => {
  vi.clearAllMocks();
  m.claims.clear();
  m.jobs.clear();
  m.jobs.set("job-1", { id: "job-1", userId: "user-a", status: "pending_approval", type: "once", agentSlug: "bot", task: "t" });
});

describe("schedule-approval", () => {
  const card = (creatorUserId: string) =>
    sealCard({ data: { actionType: "schedule-approval", scheduledJobId: "job-1", creatorUserId, agentSlug: "bot" } }).data!;

  it("lets the job's owner decline it", async () => {
    expect((await click("user-a", card("user-a"), "schedule-decline")).status).toBe(200);
    expect(m.jobUpdate).toHaveBeenCalledWith({ where: { id: "job-1" }, data: { status: "cancelled" } });
  });

  it("refuses anyone else, whatever the card claims, and changes nothing", async () => {
    for (const clicker of ["user-b", "user-c"]) {
      expect((await click(clicker, card(clicker), "schedule-decline")).status, clicker).toBe(404);
      expect((await click(clicker, card(clicker), "schedule-approve")).status, clicker).toBe(404);
    }
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it("answers another member clicking the creator's card, and leaves the card and the job alone", async () => {
    for (const clicker of ["user-b", "user-c"]) {
      for (const action of ["schedule-approve", "schedule-decline"]) {
        const answer = await click(clicker, card("user-a"), action);
        expect(answer.status, `${clicker} ${action}`).toBe(403);
        expect(answer.body).toMatchObject({ type: "error", message: expect.stringMatching(/^Only .+ can approve or decline/) });
      }
    }
    expect(m.jobUpdate).not.toHaveBeenCalled();
    expect(cardTouched()).toBe(false);
  });

  it("tells the creator when the job is gone, and replaces the card", async () => {
    m.jobs.clear();
    expect((await click("user-a", card("user-a"), "schedule-approve")).body).toMatchObject({ finalMessage: "This scheduled job no longer exists." });
    expect(cardTouched()).toBe(true);
  });

  it("answers a card posted before cards were sealed with \"expired\"", async () => {
    const unsigned = { actionType: "schedule-approval", scheduledJobId: "job-1", creatorUserId: "user-a" };
    expect(await click("user-a", unsigned, "schedule-approve")).toEqual({ status: 422, body: { type: "error", message: "This card has expired — ask again." } });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it("refuses a card whose fields were edited after signing", async () => {
    const edited = { ...card("user-a"), creatorUserId: "user-b" };
    expect((await click("user-b", edited, "schedule-decline")).status).toBe(422);
    const unsigned = { actionType: "schedule-approval", scheduledJobId: "job-1", creatorUserId: "user-b" };
    expect((await click("user-b", unsigned, "schedule-decline")).status).toBe(422);
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });
});

describe("capacity-retry", () => {
  const card = sealCard({ data: { actionType: "capacity-retry", retryToken: "tok-a", userId: "user-a", agentSlug: "bot", channelId: "ch", conversationId: "conv-1" } }).data!;

  it("acts on the token for the card's own person, with their ids", async () => {
    m.cancelRetry.mockImplementation(async (_t: string, ids: readonly string[]) => ids.includes("user-a"));
    expect((await click("user-a", card, "capacity-retry-cancel")).status).toBe(200);
    expect(m.cancelRetry).toHaveBeenLastCalledWith("tok-a", ["user-a"]);
  });

  it("answers anyone else, and leaves the card, the token and the poller alone", async () => {
    for (const clicker of ["user-b", "user-c"]) {
      for (const action of ["capacity-retry-now", "capacity-retry-cancel"]) {
        const answer = await click(clicker, card, action);
        expect(answer.status, `${clicker} ${action}`).toBe(403);
        expect(answer.body).toMatchObject({ type: "error", message: expect.stringMatching(/^Only .+ can retry or stop/) });
      }
    }
    expect(m.retryNow).not.toHaveBeenCalled();
    expect(m.cancelRetry).not.toHaveBeenCalled();
    expect(cardTouched()).toBe(false);
  });

  it("retries once: the same card clicked again does nothing", async () => {
    m.retryNow.mockResolvedValue(true);
    expect((await click("user-a", card, "capacity-retry-now")).body).toMatchObject({ finalMessage: "▶ Retrying now…" });
    expect((await click("user-a", card, "capacity-retry-now")).body).toMatchObject({ finalMessage: "This retry was already handled." });
    expect(m.retryNow).toHaveBeenCalledOnce();
  });

  it("refuses a card pointed at another token", async () => {
    expect((await click("user-b", { ...card, retryToken: "tok-other" }, "capacity-retry-now")).status).toBe(422);
    expect(m.retryNow).not.toHaveBeenCalled();
  });
});

describe("agent-call", () => {
  const fields = { targetAgentSlug: "target", task: "do it", proposerAgentSlug: "proposer", conversationId: "conv-1", channelId: "ch-1", spacesAppId: "app-1", orgId: "org-1" };
  const card = (over: Record<string, unknown> = {}) => ({
    actionType: "agent-call",
    ...fields,
    signature: `sig:${JSON.stringify({ actionType: "agent-call", ...fields })}`,
    ...over,
  });

  it("answers a proposal card that names no org (posted before it did) with \"expired\"", async () => {
    const { orgId: _org, ...old } = fields;
    const oldCard = { actionType: "agent-call", ...old, signature: `sig:${JSON.stringify({ actionType: "agent-call", ...old })}` };
    expect(await click("user-a", oldCard, "agent-call-run")).toEqual({ status: 422, body: { type: "error", message: "This card has expired — ask again." } });
  });

  it("refuses a card whose channel or app was swapped", async () => {
    expect((await click("user-a", card({ channelId: "ch-other" }), "agent-call-dismiss")).status).toBe(422);
    expect((await click("user-a", card({ spacesAppId: "app-other" }), "agent-call-dismiss")).status).toBe(422);
  });

  it("refuses a person of another org, before any agent lookup", async () => {
    expect((await click("user-c", card(), "agent-call-run")).status).toBe(404);
    expect(m.agentFindFirst).not.toHaveBeenCalled();
  });

  it("looks the proposer up in the card's (the clicker's) org only", async () => {
    m.agentFindFirst.mockResolvedValue(null);
    expect((await click("user-b", card(), "agent-call-run")).status).toBe(422);
    expect(m.agentFindFirst).toHaveBeenCalledWith({ where: { spacesAppId: "app-1", orgId: "org-1", slug: "proposer" } });
  });
});

describe("twin-approval", () => {
  const card = sealCard({
    data: { actionType: "twin-approval", mentionedUserId: "user-a", workspaceId: "ws-1", targetChannelId: "ch-1", targetConversationId: "conv-1", messageContent: "hello", deliveryAction: "reply", destinationKind: "origin_thread" },
  }).data!;

  it("delivers a signed card for its own person, once", async () => {
    m.deliver.mockResolvedValue({ ok: true, doneMsg: "Sent", wasEdited: false, finalContent: "hello" });
    expect((await click("user-a", card, "twin-approve")).status).toBe(200);
    expect((await click("user-a", card, "twin-approve")).body).toMatchObject({ finalMessage: "This approval was already handled." });
    expect((await click("user-a", card, "twin-decline")).body).toMatchObject({ finalMessage: "This approval was already handled." });
    expect(m.deliver).toHaveBeenCalledOnce();
  });

  it("can be tried again after a delivery that failed", async () => {
    m.deliver.mockResolvedValueOnce({ ok: false, error: "Spaces is down" });
    m.deliver.mockResolvedValueOnce({ ok: true, doneMsg: "Sent", wasEdited: false, finalContent: "hello" });
    expect((await click("user-a", card, "twin-approve")).body).toEqual({ type: "error", message: "Spaces is down" });
    expect((await click("user-a", card, "twin-approve")).body).toMatchObject({ type: "close_screen", finalMessage: "Sent" });
  });

  it("delivers nothing for an edited destination or text", async () => {
    for (const edit of [{ destinationKind: "channel", destinationChannelId: "ch-elsewhere" }, { messageContent: "other" }, { workspaceId: "ws-2" }]) {
      expect((await click("user-a", { ...card, ...edit }, "twin-approve")).status).toBe(422);
    }
    expect(m.deliver).not.toHaveBeenCalled();
  });

  it("refuses another person's card", async () => {
    expect((await click("user-b", card, "twin-approve")).status).toBe(403);
    expect(m.deliver).not.toHaveBeenCalled();
  });
});

describe("start-goal", () => {
  it("refuses a card with no signed envelope (the old unsigned path is gone)", async () => {
    m.agentFindFirst.mockResolvedValue(null);
    vi.mocked((await import("../db.js")).prisma.agent.findMany).mockResolvedValue([{ id: "ag", orgId: "org-1", slug: "bot", name: "Bot", spacesAppId: null }] as never);
    const data = { actionType: "start-goal", condition: "done", agentSlug: "bot", channelId: "ch", conversationId: "conv-1", userId: "user-a" };
    expect(await click("user-a", data, "start-goal")).toEqual({ status: 400, body: { type: "error", message: "Invalid goal suggestion signature" } });
  });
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
});
