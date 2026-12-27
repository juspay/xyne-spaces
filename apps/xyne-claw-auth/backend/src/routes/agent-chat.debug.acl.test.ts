import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /:slug/chat/:convId/debug in a thread several people and agents share, against the real database
 * rules. B may edit "helper" only. The runtime's bundle holds every run of the thread.
 */

const THREAD = "cthread100000000000000000";
const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, bundle: {} as Record<string, unknown> }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async () => "ok"),
}));
vi.mock("../acl/policies/agent.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  see: async () => true,
  edit: async (_p: unknown, slug: string) => slug === "helper",
}));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAgentEditAccess: vi.fn(async () => ({ canEdit: true })),
}));
vi.mock("../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  internalFetch: vi.fn(async () => ({ ok: true, status: 200, json: async () => structuredClone(state.bundle) })),
}));
vi.mock("../lib/service-assertion.js", async (importOriginal) => ({ ...(await importOriginal<object>()), serviceAuthHeaders: () => ({}) }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
const { agentChatRouter } = await import("./agent-chat.js");

const row = (sessionId: string, userId: string, agentSlug: string, usedUserToken = false) => ({
  id: `row-${sessionId}`, sessionId, userId, agentSlug, usedUserToken, orgId: "org-1", conversationId: THREAD, triggerSource: "spaces",
  status: "completed", task: "t", startedAt: new Date(), completedAt: new Date(), toolInvocations: [],
});

function debugAs(userId: string): Promise<{ status: number; body: Record<string, any> }> {
  return runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let code = 200;
    const url = `/helper/chat/${THREAD}/debug`;
    const req = { method: "GET", url, originalUrl: url, path: url, headers: { "x-user-id": userId, "x-org-id": "org-1" }, body: {}, query: {} } as unknown as Request;
    const res = {
      headersSent: false, locals: {},
      status(c: number) { code = c; return this; },
      setHeader() { return this; },
      json(body: Record<string, any>) { resolve({ status: code, body }); return this; },
    } as unknown as Response;
    (agentChatRouter as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void })
      .handle(req, res, (e?: unknown) => reject(e ?? new Error("unrouted")));
  }));
}

beforeEach(() => {
  const runs = [["s-b", "b"], ["s-shared", "a"], ["s-private", "a"], ["s-other-private", "a"], ["s-unknown", "a"]];
  state.tables = {
    Conversation: [{ id: THREAD, ownerUserId: "a", orgId: "org-1", kind: "thread", agentSlug: null }],
    ChatMessage: [],
    AgentRun: [row("s-b", "b", "helper"), row("s-shared", "a", "helper"), row("s-private", "a", "helper", true), row("s-other-private", "a", "other", true)],
  };
  state.bundle = {
    success: true,
    data: {
      debugDir: "/sessions/example/debug",
      runs: runs.map(([sessionId, userId]) => ({ fileName: `${sessionId}.json`, data: { sessionId, userId, task: `task ${sessionId}` } })),
      subagents: runs.map(([sessionId]) => ({ fileName: `sub-${sessionId}.json`, data: { parentSessionId: sessionId } })),
      debugSession: { sessionId: "s-other-private", userId: "a" },
      debugEvents: [{ kind: "tool_execution_start", tool: "gmail" }],
    },
  };
});

describe("an editor of one agent, in a shared thread", () => {
  it("sees that agent's runs, and nothing of a private run or one whose row they may not read", async () => {
    const { status, body } = await debugAs("b");
    expect(status).toBe(200);
    expect(body["data"]).not.toHaveProperty("debugDir");
    expect(body["data"].runs.map((r: any) => r.data.sessionId)).toEqual(["s-b", "s-shared"]);
    expect(body["data"].subagents.map((s: any) => s.data.parentSessionId)).toEqual(["s-b", "s-shared"]);
    expect(body["data"].debugSession).toBeNull();
    expect(body["data"].debugEvents).toEqual([]);
    // Their own run's text stays; a teammate's is withheld.
    expect(body["data"].runs[0].data.task).toBe("task s-b");
    expect(JSON.stringify(body)).not.toContain("task s-shared");
  });

  it("gets the events the session itself holds, not the separate list", async () => {
    (state.bundle["data"] as Record<string, unknown>)["debugSession"] = { sessionId: "s-b", userId: "b", events: [{ kind: "tool_execution_start", tool: "calendar" }] };
    const { body } = await debugAs("b");
    expect(body["data"].debugEvents).toEqual([{ kind: "tool_execution_start", tool: "calendar" }]);
  });
});
