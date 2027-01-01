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
    verifyWrite: vi.fn((_actions: unknown[], _signature: string) => false),
    claim: vi.fn(async () => null),
    runWrite: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
    job: null as Record<string, any> | null,
    inThread: true,
    delegate: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ delegationId: "d1" })),
    enqueue: vi.fn(async (...args: unknown[]) => (typeof args[0] === "string" ? args[0] : "bull-1")),
    cancel: vi.fn(async (..._args: unknown[]) => undefined),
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
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (m.orgs[where.id] ? { orgId: m.orgs[where.id], name: where.id } : null)) },
    agent: { findMany: vi.fn(async () => [{ id: "ag-1", orgId: "org-1", slug: "helper", name: "Helper", spacesAppId: null, config: null }]) },
    scheduledJob: {
      findUnique: vi.fn(async () => (m.job ? { ...m.job } : null)),
      update: vi.fn(async ({ data }: { data: object }) => Object.assign(m.job!, data)),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
        if (Object.entries(where).some(([key, value]) => m.job![key] !== value)) return { count: 0 };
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
  writeActionPayload: (action: object) => action,
  verifyActionSignatureAny: m.verifyWrite,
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
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => m.stub({ set: m.claim, del: async () => 1 }) } }));
for (const path of [
  "../lib/safe-fetch.js", "../lib/run-control.js", "../lib/spaces-request-auth.js",
  "../lib/spaces-agent-client.js", "../repositories/index.js",
  "../lib/session-context.js", "../lib/agent-widget-binding.js",
  "../lib/message-queue.js", "../lib/callable-agent-resolver.js", "../surfaces/spaces/client.js", "../lib/fast-mode.js",
  "../lib/xyne-ai-continuation.js", "../lib/skill-apply.js", "../lib/artifact-app-apply.js", "../middleware/agent-acl.js",
  "../lib/agent-tools-apply.js", "../lib/conversation-fork.js", "../queue/run-recovery-worker.js", 
  "../lib/spaces-bot.js", "../queue/provider-retry-worker.js",
]) {
  vi.doMock(path, () => m.stub());
}
vi.doMock("../mcp/connector-definitions.js", () => m.stub({ hasConnectorDefinition: async () => true }));
vi.doMock("../lib/mcp-connection-relay.js", () => ({
  agentOrgIdForSpacesApp: async () => undefined,
  DeviceSignatureRequiredError: class extends Error {},
  NoConnectionError: class extends Error {},
  ConnectionChangedError: class extends Error {},
  runApprovedMcpWrite: m.runWrite,
}));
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

describe("write card signatures", () => {
  const card = { actionType: "write", userId: "user-a", serverType: "spaces", tool: "send", params: "{}", cardId: "card-1" };
  const signature = randomBytes(32).toString("hex");

  it("verifies and claims the supplied signature in either case", async () => {
    for (const value of [signature, signature.toUpperCase()]) {
      m.verifyWrite.mockReturnValueOnce(false).mockReturnValueOnce(true);
      expect((await click("user-a", { ...card, signature: value }, "decline-write")).status).toBe(409);
      expect(m.claim).toHaveBeenLastCalledWith("flow-action:write:card-1", "1", "EX", expect.any(Number), "NX");
      expect(m.verifyWrite.mock.lastCall?.[1]).toBe(value);
    }
  });

  it("verifies a card's signature whole, with the terms it carries", async () => {
    const terms = Buffer.from(JSON.stringify({ id: "w-1", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    const result = await click("user-a", { ...card, signature: `${signature}.${terms}` }, "decline-write");
    expect(result.status).not.toBe(400);
    expect(m.verifyWrite.mock.lastCall?.[1]).toBe(`${signature}.${terms}`);
  });

  it("requires 64 hex digits, and nothing but terms after them, before verification", async () => {
    for (const value of [undefined, "", 1, signature.slice(1), signature + "0", signature + " ", signature + ".", signature + ".a.b", signature + "\\n", "z" + signature.slice(1)]) {
      const result = await click("user-a", { ...card, signature: value }, "decline-write");
      expect(result.status).toBe(400);
    }
    expect(m.verifyWrite).not.toHaveBeenCalled();
    expect(m.claim).not.toHaveBeenCalled();
  });

  it("takes a card only as it was posted: its agent, place and own id are signed", async () => {
    const { writeCardBinding } = await vi.importActual<typeof import("../lib/write-card-render.js")>("../lib/write-card-render.js");
    const posted = { ...card, agentSlug: "helper", spacesAppId: "", channelId: "ch-1", conversationId: "conv-1" };
    const signed = JSON.stringify(writeCardBinding(posted));
    m.verifyWrite.mockImplementation((payloads) => payloads.some((p) => JSON.stringify(writeCardBinding(p as object)) === signed && !("automation" in (p as object)) && "cardId" in (p as object)));
    try {
      // Past the signature: the claim that makes a card single-use (none is given here).
      expect((await click("user-a", { ...posted, signature }, "decline-write")).status).toBe(409);
      for (const over of [{ agentSlug: "other" }, { conversationId: "conv-2" }, { cardId: "card-2" }, { cardId: undefined }]) {
        expect((await click("user-a", { ...posted, signature, ...over }, "decline-write")).body, JSON.stringify(over)).toMatchObject({ type: "error", code: "INTEGRITY_FAILED" });
      }
    } finally {
      m.verifyWrite.mockImplementation(() => false);
    }
  });

  it("answers every button the approval and the failed card have, and no other", async () => {
    const { buildWriteApprovalFlow, buildWriteResultFlow } = await import("xyne-claw-shared");
    const action = { serverType: "github", tool: "create_issue", params: {}, userId: "user-a", agentSlug: "helper", cardId: "card-1", signature };
    const flows = [buildWriteApprovalFlow("d", action), buildWriteResultFlow({ tool: action.tool, ok: false, heading: "h", details: [], retry: action })];
    const buttons = new Set([...JSON.stringify(flows).matchAll(/"actionId":"([^"]+)"/g)].map((found) => found[1]!));
    expect(buttons.size).toBe(5);
    for (const button of buttons) {
      m.verifyWrite.mockReturnValueOnce(false).mockReturnValueOnce(true);
      expect((await click("user-a", { ...card, signature }, button)).status, button).toBe(409);
    }
    expect((await click("user-a", { ...card, signature }, "something-else")).status).toBe(400);
  });

  it("tells who can approve an automation's action when the clicker's approval isn't enough", async () => {
    const { DataPlaneError } = await import("../lib/data-plane.js");
    for (const [reason, message] of [
      ["delegation-not-allowed", "Only the automation's owner can approve this action."],
      ["delegation-missing", "allow approvals by others"],
      ["device-unknown", "from a browser that can sign it"],
    ]) {
      m.verifyWrite.mockReturnValueOnce(true);
      m.claim.mockResolvedValueOnce("OK" as never);
      m.runWrite.mockRejectedValueOnce(Object.assign(new DataPlaneError(403, "refused"), { status: 403, reason }));
      const result = await click("user-b", { ...card, serverType: "github", signature }, "approve-write");
      expect(result).toMatchObject({ status: 403, body: { code: reason, message: expect.stringContaining(message!) } });
      expect(m.runWrite.mock.lastCall?.[0]).toMatchObject({ ownerUserId: "user-a", proof: { delegation: { feature: "automation-approve" } } });
    }
  });
});

describe("the click's principal", () => {
  it("refuses a click that names no person", async () => {
    expect((await click("", { actionType: "schedule-approval" }, "schedule-decline")).status).toBe(401);
  });

  it("answers a clicker with no Claw org with what to do, not a bare 404", async () => {
    const { resolveClawUserIdForSpacesIdentity } = await import("../lib/users-jit.js");
    const left = await click("user-new", { actionType: "schedule-approval" }, "schedule-decline");
    expect(left).toMatchObject({ status: 403, body: { type: "error", message: expect.stringContaining("organization admin") } });
    vi.mocked(resolveClawUserIdForSpacesIdentity).mockResolvedValueOnce(undefined);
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

describe("a card with another time for a scheduled job", async () => {
  const { sealCard } = await import("../lib/card-signing.js");
  const card = (over: Record<string, unknown> = {}) => sealCard<{ data?: Record<string, unknown> }>({
    data: { actionType: "job-reschedule", scheduledJobId: "job-1", creatorUserId: "user-a", agentSlug: "helper", from: "0 9 * * *", to: "0 10 * * *", ...over },
  }).data!;
  const approve = async (data = card(), clicker = "user-a") => {
    const { status, body } = await click(clicker, data, "reschedule-approve");
    return { status, ...(body as { type: string; message?: string; finalMessage?: string }) };
  };

  beforeEach(() => {
    m.enqueue.mockClear();
    m.cancel.mockClear();
    m.job = { id: "job-1", userId: "user-a", orgId: "org-1", agentSlug: "helper", type: "cron", cronExpression: "0 9 * * *", status: "active", bullSchedulerId: "cron-job-1", bullJobId: null, channelId: null, conversationId: null, nextRunAt: null, delayMs: null };
  });

  it("approved, moves the job", async () => {
    expect((await approve()).finalMessage).toContain("new time");
    expect(m.job).toMatchObject({ status: "active", cronExpression: "0 10 * * *" });
    expect(m.enqueue).toHaveBeenCalledWith("cron-job-1", expect.objectContaining({ scheduledJobId: "job-1", userId: "user-a" }), "0 10 * * *");
  });

  it("approved, moves a one-time job", async () => {
    const [from, to] = [new Date(Date.now() + 3_600_000), new Date(Date.now() + 7_200_000)];
    Object.assign(m.job!, { type: "once", cronExpression: null, nextRunAt: from, bullJobId: "once-job-1", bullSchedulerId: null });
    // The test's updateMany compares by identity, as the row's own Date is passed back.
    await approve(card({ from: from.toISOString(), to: to.toISOString() }));
    expect(m.cancel).toHaveBeenCalledWith("once-job-1");
    expect(m.enqueue).toHaveBeenCalledOnce();
    expect(m.job).toMatchObject({ nextRunAt: to, status: "active" });
  });

  it("declined, or approved by someone else or with other times than signed, leaves the job", async () => {
    expect((await click("user-a", card(), "reschedule-decline")).body).toMatchObject({ type: "close_screen" });
    expect((await approve(card(), "user-b")).status).toBe(403);
    expect((await approve({ ...card(), to: "* * * * *" })).status).toBe(422);
    const { cardSignature: _none, ...unsigned } = card();
    expect((await approve(unsigned)).status).toBe(422);
    expect(m.job).toMatchObject({ cronExpression: "0 9 * * *" });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("does nothing once the job has another time, or is cancelled or gone", async () => {
    m.job!["cronExpression"] = "0 8 * * *";
    expect((await approve()).finalMessage).toContain("changed after this card");
    Object.assign(m.job!, { cronExpression: "0 9 * * *", status: "cancelled" });
    expect((await approve()).finalMessage).toContain("cancelled");
    m.job = null;
    expect((await approve()).finalMessage).toContain("no longer exists");
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("doesn't move a one-time job to a time that has passed, or one that has started", async () => {
    const past = new Date(Date.now() - 1000);
    const from = new Date(Date.now() + 60_000);
    Object.assign(m.job!, { type: "once", cronExpression: null, nextRunAt: from });
    expect((await approve(card({ from: from.toISOString(), to: past.toISOString() }))).finalMessage).toContain("has passed");
    m.job!["nextRunAt"] = past;
    expect((await approve(card({ from: past.toISOString(), to: from.toISOString() }))).finalMessage).toContain("old time has come");
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("keeps a paused job paused, with the new time", async () => {
    m.job!["status"] = "paused";
    await approve();
    expect(m.job).toMatchObject({ status: "paused", cronExpression: "0 10 * * *" });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("isn't reported as moved when the old run can't be taken out of the queue", async () => {
    const [from, to] = [new Date(Date.now() + 3_600_000), new Date(Date.now() + 7_200_000)];
    Object.assign(m.job!, { type: "once", cronExpression: null, nextRunAt: from, bullJobId: "once-job-1" });
    m.cancel.mockRejectedValueOnce(new Error("locked"));
    expect(await approve(card({ from: from.toISOString(), to: to.toISOString() }))).toMatchObject({ type: "error" });
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("clicked twice at once, moves and says so both times", async () => {
    const data = card();
    for (const answer of await Promise.all([approve(data), approve(data)])) expect(answer.finalMessage).toContain("new time");
    expect(m.job).toMatchObject({ cronExpression: "0 10 * * *" });
  });

  it("clicked twice at once, doesn't say it moved when it couldn't be queued", async () => {
    m.enqueue.mockRejectedValueOnce(new Error("redis")).mockRejectedValueOnce(new Error("redis"));
    const data = card();
    for (const answer of await Promise.all([approve(data), approve(data)])) expect(answer).toMatchObject({ type: "error" });
  });

  it("can be approved again when the new time couldn't be queued", async () => {
    m.enqueue.mockRejectedValueOnce(new Error("redis"));
    const data = card();
    expect(await approve(data)).toMatchObject({ type: "error" });
    expect((await click("user-a", data, "reschedule-decline")).body).toMatchObject({ type: "error", message: expect.stringContaining("already has the new time") });
    expect((await approve(data)).finalMessage).toContain("new time");
    expect(m.enqueue).toHaveBeenCalledTimes(2);
  });
});
