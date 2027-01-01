import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * agent-chat.ts's own router, guard and handlers, against an in-memory prisma running the real
 * ACL backstop and the real conversation policy. Org 1: A owns the direct chat "chat-a"; B is
 * another member. Agent visibility is acl/policies/agent.ts's (its relation filters are beyond
 * the testkit): "helper" is anyone's in org 1.
 */

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, clones: [] as unknown[], cloneError: "stop here", pastSdlc: false }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0]!.trim() || undefined : undefined),
  checkConversationAccess: vi.fn(async () => "unknown"),
}));
vi.mock("../acl/policies/agent.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../acl/policies/agent.js")>();
  const helper = async (p: { orgId?: string }, slug: string) => p.orgId === "org-1" && slug === "helper";
  // invoke passes with the agent's row, which the new-chat handler runs.
  const invoke = async (p: { orgId?: string }, slug: string) => (await helper(p, slug)) && { ok: true as const, value: { id: "ag-1", slug, orgId: "org-1", config: {} } };
  // seen passes with the row; the person sees "helper" by an alias only (user-a's Spaces id).
  const seen = async (p: { orgId?: string }, slug: string) => (await helper(p, slug)) && { ok: true as const, value: { id: "ag-1", slug, orgId: "org-1", config: {} } };
  return { ...orig, see: helper, seen, invoke };
});
// A session's clone: recorded, and refused so the handler stops there.
vi.mock("../lib/run-control.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cloneSession: vi.fn(async (args: unknown) => (state.clones.push(args), { success: false, error: state.cloneError })),
}));
// The new-chat handler stops right after it claims the id it minted.
vi.mock("../lib/sdlc-repository-context.js", () => ({
  resolveSdlcRepositoryForUser: vi.fn(async () => (state.pastSdlc ? { ok: true } : { ok: false, status: 418, error: "stop here" })),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

vi.mock("../redis.js", async (importOriginal) => ({ ...(await importOriginal<object>()), redisService: { getConnection: () => new Proxy({}, { get: (_t, name) => (name === "duplicate" ? () => ({ on: () => undefined, subscribe: async () => null }) : async () => null) }) } }));

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { agentChatRouter } = await import("./agent-chat.js");

const user = (userId: string, orgId = "org-1"): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");

async function call(p: Principal, method: string, url: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const send = () => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    let statusCode = 200;
    const parsed = new URL(url, "http://test");
    const req = {
      method,
      url,
      originalUrl: url,
      path: parsed.pathname,
      headers: p.kind === "service" ? {} : { "x-user-id": p.userId, "x-org-id": p.orgId, ...headers },
      body,
      query: Object.fromEntries(parsed.searchParams),
    } as unknown as Request;
    const res = {
      headersSent: false,
      locals: {},
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      writeHead(code: number) { statusCode = code; return this; },
      write(frame: string) { const [, event, data] = /^event: (.+)\ndata: (.+)\n\n$/.exec(frame)!; resolve({ status: statusCode, body: { event, data: JSON.parse(data!) } }); return true; },
      json(payload: Record<string, unknown>) { resolve({ status: statusCode, body: payload }); return this; },
      end() { resolve({ status: statusCode, body: {} }); return this; },
    } as unknown as Response;
    (agentChatRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: { unrouted: true } })));
  });
  return runAs(p, send);
}

const owners = () => (state.tables["Conversation"] ?? []).map((c) => `${String(c["id"])}:${String(c["ownerUserId"])}`).sort();
const NOT_FOUND = { status: 404, body: { success: false, error: "Not found" } };

beforeEach(() => {
  state.tables = {
    Conversation: [{ id: "chat-a", ownerUserId: "user-a", orgId: "org-1", kind: "direct" }],
    ChatMessage: [{ id: "m-1", conversationId: "chat-a", agentSlug: "helper", userId: "user-a", orgId: "org-1", role: "user", content: "mine", status: "completed" }],
  };
});

describe("another member against a person's conversation", () => {
  it("POST /:slug/chat into it: 404, nothing claimed or written", async () => {
    expect(await call(B, "POST", "/helper/chat", { message: "hi", conversationId: "chat-a" })).toEqual(NOT_FOUND);
    expect(await call(B, "POST", "/helper/chat", { message: "hi", conversationId: "chat-a__branch__m-1" })).toEqual(NOT_FOUND);
    expect(owners()).toEqual(["chat-a:user-a"]);
    expect(state.tables["ChatMessage"]).toHaveLength(1);
  });

  it.each([
    ["DELETE", "/helper/chat/chat-a", {}],
    ["GET", "/helper/chat/chat-a/messages", {}],
    ["POST", "/helper/chat/chat-a/regenerate", { assistantMessageId: "m-2" }],
    ["POST", "/helper/chat/chat-a/open", { refs: [] }],
    ["PATCH", "/helper/chat/chat-a", { title: "taken" }],
    ["POST", "/helper/chat/chat-a/notes", { turns: [{ role: "user", content: "x" }] }],
  ] as const)("%s %s: 404, and the conversation is untouched", async (method, url, body) => {
    expect(await call(B, method, url, body)).toEqual(NOT_FOUND);
    expect(owners()).toEqual(["chat-a:user-a"]);
    expect(state.tables["ChatMessage"]).toHaveLength(1);
  });
});

describe("ids a person may not claim by naming them", () => {
  it.each(["app_x_1_default", "automation-0f3c", "a2a_s1", "scheduled_job-1_1"])("%s: 404 and no claim", async (id) => {
    expect(await call(B, "POST", "/helper/chat", { message: "hi", conversationId: id })).toEqual(NOT_FOUND);
    expect(await call(B, "GET", `/helper/chat/${id}/messages`)).toEqual(NOT_FOUND);
    expect(await call(B, "PATCH", `/helper/chat/${id}`, { title: "t" })).toEqual(NOT_FOUND);
    expect(owners()).toEqual(["chat-a:user-a"]);
  });
});

describe("approving a Spaces write", () => {
  const action = { serverType: "xyne-spaces", tool: "spaces-create-ticket", params: {}, userId: "user-a", signature: "sig-1" };
  const approve = (body: object) => call(A, "POST", "/helper/chat/approve-action", { pendingAction: action, ...body });

  it("is done on the agent that asked for it, in the person's own chat", async () => {
    const row = state.tables["ChatMessage"]![0]!;
    row["pendingActions"] = [{ signature: "sig-1" }];
    // Past that check: the claim that lets it run once (none is given here).
    expect((await approve({ conversationId: "chat-a" })).status).toBe(409);
    expect((await approve({})).status).toBe(403);
    row["agentSlug"] = "other";
    expect((await approve({ conversationId: "chat-a" })).status).toBe(403);
  });
});

describe("a new chat", () => {
  it("claims the id the handler mints for the person who sent it", async () => {
    const res = await call(B, "POST", "/helper/chat", { message: "hi" });
    expect(res.status).toBe(418);
    const minted = owners().filter((o) => o !== "chat-a:user-a");
    expect(minted).toHaveLength(1);
    expect(minted[0]).toMatch(/^chat-[0-9a-f-]{36}:user-b$/);
  });

  it("refuses an agent the person can't see (its check comes first), and claims nothing", async () => {
    expect(await call(B, "POST", "/private/chat", { message: "hi", conversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e01" })).toEqual(NOT_FOUND);
    expect(owners()).toEqual(["chat-a:user-a"]);
  });

  it("claims a named new chat only when every check of the guard passes: a later check failing leaves no row", async () => {
    // conversationId passes conversation.write (unclaimed chat-), then designArtifactAttachmentId
    // fails attachment.own: the claim waited for it, so nothing is written.
    expect(await call(B, "POST", "/helper/chat", { message: "hi", conversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e01", designArtifactAttachmentId: "att-theirs" })).toEqual(NOT_FOUND);
    expect(owners()).toEqual(["chat-a:user-a"]);
  });
});

describe("answering again from an earlier message", () => {
  const turn = { conversationId: "chat-a", isRegenerate: true, parentUserMessageId: "m-1", sealedTask: { keyId: "k1", epk: "ZXBr", sealed: "Ym94" } };

  it("copies the session with the turn's signature, and ends as a run refused for want of approval when the copy is", async () => {
    state.clones = [];
    Object.assign(state, { pastSdlc: true, cloneError: "approval-required" });
    try {
      const res = await call(A, "POST", "/helper/chat", turn, { "x-claw-device-signature": "dev_1.cGF5bG9hZA.c2ln" });
      const placeholder = state.tables["ChatMessage"]!.find((m) => m["role"] === "assistant")!;
      expect(state.clones).toEqual([{
        agent: { id: "ag-1", orgId: "org-1", slug: "helper" }, userId: "user-a", conversationId: "chat-a",
        source: "chat-a", target: `chat-a__branch__${String(placeholder["id"])}`, deviceSignature: "dev_1.cGF5bG9hZA.c2ln",
      }]);
      expect(res).toMatchObject({ status: 200, body: { event: "done", data: { status: "failed", errorCode: "approval-required", parentId: "m-1" } } });
      expect(placeholder).toMatchObject({ status: "failed" });
      expect(state.tables["AgentRun"]).toMatchObject([{ status: "failed" }]);
    } finally {
      Object.assign(state, { pastSdlc: false, cloneError: "stop here" });
    }
  });

  it("answers any other failed copy with an error, and closes the turn's run", async () => {
    state.pastSdlc = true;
    try {
      expect(await call(A, "POST", "/helper/chat", turn)).toEqual({ status: 500, body: { success: false, error: "stop here" } });
      expect(state.tables["AgentRun"]).toMatchObject([{ status: "failed" }]);
    } finally {
      state.pastSdlc = false;
    }
  });
});

describe("a turn's files", () => {
  const file = (id: string, mimeType: string, mb: number) => ({ id, mimeType, size: mb * 1024 * 1024, uploaderUserId: "user-b", orgId: "org-1" });
  it("counts images and videos against what one run can carry, and documents not", async () => {
    state.tables["ChatAttachment"] = [file("i1", "image/png", 20), file("i2", "image/png", 20), file("d1", "application/pdf", 25), file("d2", "application/pdf", 25)];
    const send = (attachmentIds: string[]) => call(B, "POST", "/helper/chat", { message: "hi", attachmentIds });
    expect(await send(["i1", "i2"])).toMatchObject({ status: 400, body: { error: expect.stringContaining("35 MB") } });
    expect((await send(["i1", "d1", "d2"])).status).toBe(418);
  });
});

describe("forking a conversation", () => {
  it("runs the agent the guard loaded for the caller (any of their ids), not a lookup by one id", async () => {
    // No Agent rows: a lookup by the requester's one id finds nothing; the guard's row is used.
    state.tables["Agent"] = [];
    state.clones = [];
    const res = await call(A, "POST", "/helper/chat/chat-a/fork", { targetConversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e07", deviceSignature: "sig" });
    expect(res).toEqual({ status: 502, body: { success: false, error: "stop here" } });
    expect(state.clones).toEqual([expect.objectContaining({
      agent: { id: "ag-1", orgId: "org-1", slug: "helper" }, conversationId: "chat-a", source: "chat-a",
      target: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e07", fork: { refs: [] }, deviceSignature: "sig",
    })]);
  });

  it("answers a fork the person's device didn't approve with the code its page knows", async () => {
    state.cloneError = "approval-required";
    const res = await call(A, "POST", "/helper/chat/chat-a/fork", { targetConversationId: "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e08" });
    state.cloneError = "stop here";
    expect(res).toMatchObject({ status: 403, body: { code: "device-signature-required" } });
  });
});
