import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** GET /events with admins of two orgs listening at once, against the real database rules. */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  publish: (_msg: string): void => { throw new Error("no subscriber"); },
  approvals: new Map<string, string>(),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => userId === `admin-${orgId}`),
  isOrgAdmin: vi.fn(async () => false),
  requireOrgAdmin: (_q: unknown, _s: unknown, next: () => void) => next(),
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
  requireRequester: (req: Request) => req.headers["x-user-id"],
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => [...state.approvals].find(([id]) => k.endsWith(id))?.[1] ?? null,
      set: async (k: string, v: string) => { for (const id of state.approvals.keys()) if (k.endsWith(id)) state.approvals.set(id, v); },
      duplicate: () => ({ subscribe: async () => undefined, on: (_e: string, fn: (ch: string, msg: string) => void) => { state.publish = (msg) => fn("cc:events", msg); } }),
    }),
  },
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
const { controlCenterRouter } = await import("./control-center.js");

const settle = () => new Promise((r) => setTimeout(r, 20));

function send(org: string, method: string, url: string) {
  const userId = `admin-${org}`;
  const out = { status: 200, events: [] as string[], body: undefined as unknown };
  const req = { method, url, originalUrl: url, path: url, headers: { "x-user-id": userId, "x-org-id": org }, body: {}, query: {}, on: vi.fn() } as unknown as Request;
  const res = {
    headersSent: false, locals: {}, writableEnded: false,
    status(c: number) { out.status = c; return this; },
    setHeader() { return this; }, flushHeaders() {},
    write(chunk: string) { out.events.push(chunk); },
    json(b: unknown) { out.body = b; return this; },
  } as unknown as Response;
  void runAs({ kind: "user", userId, ids: [userId], orgId: org }, async () => {
    (controlCenterRouter as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void })
      .handle(req, res, (e?: unknown) => { out.body = e ?? "unrouted"; });
  });
  return out;
}

beforeEach(() => {
  state.tables = {
    AgentRun: [
      { id: "r1", sessionId: "s-1", orgId: "org-1", userId: "agent", triggerSource: "heartbeat", agentSlug: "helper" },
      { id: "r2", sessionId: "s-2", orgId: "org-2", userId: "agent", triggerSource: "heartbeat", agentSlug: "helper" },
    ],
  };
  state.approvals = new Map();
});

describe("live events", () => {
  it("each org's admin gets their own org's events, whoever else is listening", async () => {
    const one = send("org-1", "GET", "/events");
    const two = send("org-2", "GET", "/events");
    await settle();
    state.publish(JSON.stringify({ sessionId: "s-1" }));
    state.publish(JSON.stringify({ sessionId: "s-2" }));
    await settle();
    expect(one.events).toEqual([`data: {"sessionId":"s-1"}\n\n`]);
    expect(two.events).toEqual([`data: {"sessionId":"s-2"}\n\n`]);
  });
});

describe("approving a tool call of the agent's own run", () => {
  it("an admin resolves one that names no org in their own org, never another org's", async () => {
    state.approvals = new Map([["ap-1", JSON.stringify({ id: "ap-1", sessionId: "s-1", status: "pending" })]]);
    const other = send("org-2", "POST", "/approvals/ap-1/approve");
    await settle();
    expect(other.status).toBe(404);
    expect(JSON.parse(state.approvals.get("ap-1")!)["status"]).toBe("pending");
    const own = send("org-1", "POST", "/approvals/ap-1/approve");
    await settle();
    expect(own.status).toBe(200);
    expect(JSON.parse(state.approvals.get("ap-1")!)["status"]).toBe("approved");
  });
});
