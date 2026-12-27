/**
 * A card click runs as the person who clicked (actAsClicker), and the guard takes only a person in
 * an org. Each card's own checks are its handler's.
 */
import { randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";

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
    job: null as Record<string, any> | null,
    inThread: true,
    delegate: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ delegationId: "d1" })),
    enqueue: vi.fn(async (...args: unknown[]) => (typeof args[0] === "string" ? args[0] : "bull-1")),
    cancel: vi.fn(async (..._args: unknown[]) => undefined),
    /** A failed write's card: its signature holds, what running it throws, where the card and the log line go. */
    cardSigned: false,
    write: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
    botSend: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
    closed: vi.fn(async (..._args: unknown[]) => true),
    released: vi.fn(async (..._args: unknown[]) => 1),
    errors: vi.fn(),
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
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: m.errors, debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (m.orgs[where.id] ? { orgId: m.orgs[where.id], name: where.id } : null)) },
    agent: { findMany: vi.fn(async () => [{ id: "ag-1", orgId: "org-1", slug: "helper", name: "Helper", spacesAppId: null, config: null }]) },
    scheduledJob: {
      findUnique: vi.fn(async () => (m.job ? { ...m.job } : null)),
      update: vi.fn(async ({ data }: { data: object }) => Object.assign(m.job!, data)),
      updateMany: vi.fn(async ({ where, data }: { where: { status: string }; data: object }) => {
        if (m.job!["status"] !== where.status) return { count: 0 };
        Object.assign(m.job!, data);
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../middleware/verify-spaces-signature.js", () => ({ verifySpacesSignature: (_q: Request, _s: Response, next: NextFunction) => next() }));
vi.mock("./mcp.js", () => ({
  verifyActionSignature: (payload: Record<string, unknown>, signature: string) => signature === `sig:${JSON.stringify(payload)}`,
  verifyActionSignatureAny: () => m.cardSigned,
  writeActionPayload: (payload: unknown) => payload,
}));
vi.mock("../services/goalRelooper.js", () => ({ normalizeGoalCondition: (c: unknown) => (typeof c === "string" && c.trim() ? c.trim() : null) }));
const claimEventJti = vi.hoisted(() => vi.fn());
vi.mock("../lib/spaces-event-replay.js", () => ({ claimEventJti }));
vi.mock("../lib/spaces-delegation.js", () => ({
  EVENT_HEADER: "x-spaces-event",
  FLOW_ACTION_PURPOSE: "flow_action",
  verifySpacesEvent: vi.fn(async () => ({ jti: "j1", purpose: "flow_action", spacesUserId: "user-b", workspaceId: "ws-1" })),
}));
vi.mock("../lib/conversation-access.js", () => ({ checkConversationAccess: vi.fn(async () => (m.inThread ? "ok" : "denied")) }));
vi.mock("../lib/data-plane.js", () => ({ DataPlaneError: class extends Error { status = 400; }, deviceCall: m.delegate, storeText: vi.fn(async (actor: { userId: string }, kind: string) => ({ marker: `${kind} of ${actor.userId}` })) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => m.stub({ set: async () => "OK", del: m.released }) } }));
vi.mock("../lib/mcp-connection-relay.js", () => ({ runApprovedMcpWrite: m.write, agentOrgIdForSpacesApp: async () => "org-1", NoConnectionError: class extends Error {}, DeviceSignatureRequiredError: class extends Error {} }));
vi.mock("../mcp/connector-definitions.js", () => ({ hasConnectorDefinition: async () => true }));
vi.mock("../lib/credentials-loader.js", () => ({ isPrivateUserCredential: () => false }));
vi.mock("../lib/flow-card-delivery.js", () => ({ replaceFlowCardOnRow: m.closed }));
vi.mock("../lib/bot-send.js", () => ({ isBotSend: (_server: string, tool: string) => tool === "apps-send-message", sendAsBot: m.botSend }));
for (const path of [
  "../lib/safe-fetch.js", "../lib/run-control.js", "../lib/spaces-request-auth.js",
  "../lib/spaces-agent-client.js", "../repositories/index.js",
  "../lib/session-context.js", "../lib/agent-widget-binding.js",
  "../lib/message-queue.js", "../lib/callable-agent-resolver.js", "../surfaces/spaces/client.js", "../lib/fast-mode.js",
  "../lib/xyne-ai-continuation.js", "../lib/skill-apply.js", "../lib/artifact-app-apply.js", "../middleware/agent-acl.js",
  "../lib/agent-tools-apply.js", "../lib/conversation-fork.js", "../queue/run-recovery-worker.js", 
  "../queue/provider-retry-worker.js",
]) {
  vi.doMock(path, () => m.stub());
}
vi.doMock("../lib/spaces-bot.js", () => m.stub({ getAgentBotAuth: async () => ({ token: "t" }) }));
vi.doMock("../queue/scheduled-jobs-queue.js", () => m.stub({ enqueueDelayedJob: m.enqueue, enqueueCronJob: m.enqueue, cancelJob: m.cancel, cancelCronJob: m.cancel }));

const { flowActionRouter, agentFlowActionRouter } = await import("./flow-action.js");
const { runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;

/** Run POST /action's whole stack (as the runtime's service call), until it answers. */
function click(clicker: string, data: Record<string, unknown>, actionId: string, values: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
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
    body: { actionId, values, runSignature: "dev.payload.sig", ...extra, context: { flowJSON: { data, components: extra["components"] }, messageId: "msg-1", conversationId: "conv-1", userId: clicker } },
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

describe("a write card whose write fails", () => {
  beforeEach(() => { m.cardSigned = true; });
  afterEach(() => { m.cardSigned = false; });

  const approve = (tool: string) =>
    click("user-a", { actionType: "write", serverType: "github", tool, params: "{}", userId: "user-a", signature: "s", agentSlug: "helper", cardId: "card-1", surface: "xyne-ai", chatMessageId: "row-1" }, "approve-write");

  it.each([
    ["a tool's failed reply", "create_issue", m.write, new ToolResultError("Falcon: POST /x: 403 no", 403), "ToolResultError code=PERMISSION_DENIED status=403"],
    ["a refused bot send", "apps-send-message", m.botSend, new Error("Spaces 409: Falcon is archived"), "Error code=INTERNAL status=409"],
  ] as const)("logs %s by code and status, and closes the card as failed", async (_name, tool, run, failure, logged) => {
    run.mockRejectedValueOnce(failure);
    const answer = await approve(tool);
    expect(answer).toMatchObject({ status: 422, body: { type: "error" } });
    const lines = m.errors.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(lines).toContain(`err=${logged}`);
    expect(lines).not.toContain("Falcon");
    expect(m.closed).toHaveBeenCalledTimes(1);
    const card = JSON.stringify(m.closed.mock.calls[0]![0]);
    expect(card).toContain(`${tool} failed`);
    expect(card).not.toContain("Falcon");
    expect(m.released).toHaveBeenCalledWith("flow-action:write:card-1");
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

describe("a scheduled job's card", async () => {
  const { sealCard } = await import("../lib/card-signing.js");
  const { jobTextHash } = await import("../lib/scheduled-job-approval.js");
  const words = (task: string, context?: string) => [{ id: "job-task", type: "text", props: { content: task } }, ...(context ? [{ id: "job-context", type: "text", props: { content: context } }] : [])];
  const { sha256Hex } = await import("xyne-claw-shared/mcp/canonical-json");
  const card = async (creatorUserId: string, context?: string) => sealCard<{ data?: Record<string, unknown> }>({
    screen: "s", components: [],
    data: { actionType: "schedule-approval", scheduledJobId: "job-1", creatorUserId, agentId: "ag-1", agentSlug: "helper", textHash: await jobTextHash({ task: "digest", context }), ...(creatorUserId === "agent" ? { conversationId: "conv-1" } : {}) },
  } as { data: Record<string, unknown> }).data as Record<string, unknown>;
  const signature = async (over: Record<string, unknown> = {}) => ({
    deviceSignature: `dev.${Buffer.from(JSON.stringify({ op: "delegate", agent: "ag-1", job: "job-1", task: await sha256Hex("digest"), workspace: "ws-1", ...over })).toString("base64url")}.sig`,
  });
  const approve = async (clicker: string, creator: string, over?: Record<string, unknown>, context?: string, shown = words("digest", context)) =>
    click(clicker, await card(creator, context), "schedule-approve", {}, { ...(await signature(over)), components: shown });

  beforeEach(() => {
    m.inThread = true;
    m.job = { id: "job-1", userId: "agent", orgId: "org-1", agentSlug: "helper", task: "", context: null, workspaceId: "ws-1", type: "cron", cronExpression: "0 9 * * *", status: "pending_approval", channelId: null, conversationId: null, nextRunAt: null, delayMs: null };
  });

  it("of the agent's own run becomes the approver's, once, with their signed approval kept first", async () => {
    expect((await approve("user-b", "agent")).body).toMatchObject({ type: "close_screen" });
    expect(m.delegate).toHaveBeenCalledWith("delegate", { orgId: "org-1", userId: "user-b" }, await signature());
    expect(m.job).toMatchObject({ status: "active", userId: "user-b", bullSchedulerId: "cron-job-1", task: "schedule-task of user-b" });
    expect(m.enqueue).toHaveBeenCalledWith("cron-job-1", expect.objectContaining({ userId: "user-b" }), "0 9 * * *");
    await approve("user-a", "agent");
    expect(m.job).toMatchObject({ userId: "user-b" });
    expect(m.enqueue).toHaveBeenCalledOnce();
  });

  it("is refused to someone outside its thread or org, and for a job set up for another person", async () => {
    expect((await approve("user-c", "agent")).status).toBe(403);
    m.inThread = false;
    expect((await approve("user-b", "agent")).status).toBe(403);
    m.job!["userId"] = "user-a";
    expect((await approve("user-b", "user-a")).status).toBe(403);
    expect(m.delegate).not.toHaveBeenCalled();
    expect(m.job).toMatchObject({ status: "pending_approval" });
  });

  it("starts only with a signature for exactly this job that the data plane keeps", async () => {
    expect((await click("user-b", await card("agent"), "schedule-approve")).body).toMatchObject({ code: "device-signature-required" });
    for (const over of [{ task: await sha256Hex("other") }, { workspace: "ws-2" }, { context: await sha256Hex("more") }, { job: "job-2" }, { op: "run" }]) {
      expect((await approve("user-b", "agent", over)).status).toBe(409);
    }
    expect(m.delegate).not.toHaveBeenCalled();
    m.delegate.mockRejectedValueOnce(new (await import("../lib/data-plane.js")).DataPlaneError(400, "no"));
    expect((await approve("user-b", "agent")).status).toBe(403);
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(m.job).toMatchObject({ status: "pending_approval", userId: "agent" });
  });

  it("stays waiting, unchanged, when it can't be enqueued", async () => {
    m.enqueue.mockRejectedValueOnce(new Error("redis"));
    expect((await approve("user-b", "agent")).body).toMatchObject({ type: "error" });
    expect(m.job).toMatchObject({ status: "pending_approval", userId: "agent" });
    expect((await approve("user-a", "agent")).body).toMatchObject({ type: "close_screen" });
    expect(m.job).toMatchObject({ status: "active", userId: "user-a" });
  });

  it("approved by two people at once is the first one's, and stays queued", async () => {
    const answers = await Promise.all([approve("user-a", "agent"), approve("user-b", "agent")]);
    const messages = answers.map((a) => (a.body as { finalMessage: string }).finalMessage);
    expect(messages.filter((text) => text.includes("Scheduled"))).toHaveLength(1);
    expect(messages.filter((text) => text.includes("already handled"))).toHaveLength(1);
    expect(m.job).toMatchObject({ status: "active" });
    expect(m.cancel).not.toHaveBeenCalled();
  });

  it("cancelled while it is being approved stays cancelled, and leaves the queue", async () => {
    m.enqueue.mockImplementationOnce(async () => { m.job!["status"] = "cancelled"; return "cron-job-1"; });
    await approve("user-b", "agent");
    expect(m.job).toMatchObject({ status: "cancelled", userId: "agent" });
    expect(m.cancel).toHaveBeenCalledWith("cron-job-1");
  });

  it("a one-time job approved late runs soon after it is active", async () => {
    Object.assign(m.job!, { type: "once", nextRunAt: new Date(Date.now() - 60_000), delayMs: 1000n });
    await approve("user-b", "agent");
    expect(m.enqueue).toHaveBeenCalledWith(expect.objectContaining({ scheduledJobId: "job-1" }), 10_000);
    expect(m.job).toMatchObject({ status: "active", bullJobId: "bull-1" });
  });

  it("names its context too, when it has one", async () => {
    expect((await approve("user-b", "agent", {}, "ctx")).status).toBe(409);
    expect((await approve("user-b", "agent", { context: await sha256Hex("ctx") }, "ctx")).status).toBe(200);
    expect(m.job).toMatchObject({ context: "schedule-context of user-b" });
  });

  it("is refused when its words aren't the ones claw-auth put on it", async () => {
    expect((await approve("user-b", "agent", { task: await sha256Hex("other") }, undefined, words("other"))).status).toBe(409);
    expect(m.job).toMatchObject({ status: "pending_approval", task: "" });
  });

  it("declined is cancelled", async () => {
    await click("user-b", await card("agent"), "schedule-decline");
    expect(m.job).toMatchObject({ status: "cancelled" });
  });
});
