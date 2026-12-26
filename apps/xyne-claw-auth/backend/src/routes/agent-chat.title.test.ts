import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A sealed chat's title through agent-chat.ts: asked for with the run, and kept when it ends. */

type Run = { browser: { signed?: unknown }; makeTitle?: boolean };
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  redis: new Map<string, string>(),
  runs: [] as Array<Run>,
  sealedTitle: undefined as string | undefined,
  titleOf: [] as string[],
  opened: [] as unknown[][],
  sealed: [] as unknown[][],
  published: [] as Array<Record<string, unknown>>,
  bound: [] as unknown[],
  conversationId: "chat-a",
  admin: false,
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => state.redis.get(k) ?? null,
      set: async (k: string, v: string) => (state.redis.set(k, v), "OK"),
      del: async (k: string) => Number(state.redis.delete(k)),
      expire: async () => 1,
      publish: async (_ch: string, raw: string) => (state.published.push(JSON.parse(raw)), 1),
      duplicate: () => ({ subscribe: async () => 1, on: () => undefined }),
    }),
  },
}));
vi.mock("../acl/policies/agent.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  see: async () => true,
  invoke: async () => ({ ok: true as const, value: { id: "ag-1", slug: "helper", orgId: "org-1", config: {} } }),
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openForBrowser: async (scopeToken: string, refs: string[], key: unknown, signature: string) => {
    state.opened.push([scopeToken, refs, key, signature]);
    if (signature === "dev.bad.sig") throw new Error("signature-used");
    return { epk: "e", items: { [refs[0]!]: "box" } };
  },
  sealedTitleOf: async (sessionId: string) => (state.titleOf.push(sessionId), state.sealedTitle),
  heldOwnerOfRun: async (run: { orgId: string; userId: string; conversationId: string }) => ({ orgId: run.orgId, userId: run.userId, conversationId: run.conversationId }),
  sealHeld: async (owner: unknown, texts: string[], reason: string) => (state.sealed.push([owner, texts, reason]), texts.map(() => `⟦ref:r_${"t".repeat(24)}⟧`)),
}));
vi.mock("../lib/encryption-scope-token.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runEncryptionScopeToken: (s: { conversationId: string; agentId: string; orgId: string }) => `scope:${s.conversationId}:${s.agentId}:${s.orgId}`,
}));
vi.mock("../lib/turn-text.js", async (importOriginal) => ({ ...(await importOriginal<object>()), turnRunsOnDevice: async () => false, textShouldBeSealed: async () => false }));
vi.mock("../lib/callback-binding.js", () => ({
  bindRun: async (_stream: string, run: unknown) => void state.bound.push(run),
  boundRun: async (_stream: string, sid: string) => ({ sid, userId: "user-a", orgId: "org-1", conversationId: state.conversationId, agentSlug: "helper" }),
}));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isAgentAdmin: async () => state.admin }));
vi.mock("../lib/run-control.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runFor: async (_body: unknown, opts: Run) => (state.runs.push(opts), { ok: false, error: "stop here" }),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  return {
    prisma: memoryDb(new Proxy({}, {
      get: (_t, model: string) => (state.tables[model] ??= []),
      set: (_t, model: string, rows) => ((state.tables[model] = rows), true),
    }) as never).client,
  };
});

const { runAs } = await import("../acl/principal.js");
const { agentChatRouter, handleAgentChatCallback } = await import("./agent-chat.js");
const { agentRepository, agentRunRepository } = await import("../repositories/index.js");

const A = { kind: "user" as const, userId: "user-a", ids: ["user-a"], orgId: "org-1" };

function call(method: string, url: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return runAs(A, () => new Promise((resolve, reject) => {
    const parsed = new URL(url, "http://test");
    const req = { method, url, originalUrl: url, path: parsed.pathname, headers: { "x-user-id": "user-a", "x-org-id": "org-1" }, body, query: Object.fromEntries(parsed.searchParams), on: vi.fn() } as unknown as Request;
    const res = {
      headersSent: false,
      locals: {},
      on: vi.fn(),
      writeHead: vi.fn(),
      flushHeaders: vi.fn(),
      write: () => true,
      status() { return this; },
      setHeader() { return this; },
      json(payload: Record<string, unknown>) { resolve(payload); return this; },
      end() { resolve({}); return this; },
    } as unknown as Response;
    (agentChatRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => reject(err ?? new Error("unrouted")));
  }));
}

const sealedTask = { keyId: "k1", epk: "ZXBr", sealed: "Ym94" };
const meta = (title: string | null) => ({ conversationId: "chat-a", userId: "user-a", agentSlug: "helper", orgId: "org-1", title, pinned: false });

beforeEach(() => {
  state.redis.clear();
  state.runs.length = 0;
  state.titleOf.length = 0;
  state.opened.length = 0;
  state.sealed.length = 0;
  state.published.length = 0;
  state.bound.length = 0;
  state.sealedTitle = undefined;
  state.conversationId = "chat-a";
  state.admin = false;
  state.tables = { Conversation: [{ id: "chat-a", ownerUserId: "user-a", orgId: "org-1", kind: "direct" }] };
  vi.spyOn(agentRepository, "findBySlugVisibleTo").mockResolvedValue({ id: "ag-1", slug: "helper", orgId: "org-1", config: {} } as never);
});

describe("a sealed chat's title", () => {
  it("is asked for with the run until the chat has one", async () => {
    const send = async () => {
      state.runs.length = 0;
      await call("POST", "/helper/chat", { conversationId: "chat-a", sealedTask });
      return state.runs.map((r) => ({ signed: r.browser.signed, makeTitle: r.makeTitle }));
    };
    expect(await send()).toEqual([{ signed: { sealedTask }, makeTitle: true }]);
    state.tables["ChatConversationMeta"] = [meta("Launch plan")];
    expect(await send()).toEqual([{ signed: { sealedTask }, makeTitle: false }]);
  });

  it.each(["completed", "cancelled"])("a run that ended %s gives the chat the title made for it", async (status) => {
    state.sealedTitle = `⟦ref:r_${"a".repeat(24)}⟧`;
    const body = { sessionId: "s1", status, result: "" };
    const out = await runAs(A, () => handleAgentChatCallback("s1", { slug: "helper", convId: "chat-a", callbackId: "cb-1" }, body, body));
    await runAs(A, async () => out.after?.());
    await vi.waitFor(() => expect(state.tables["ChatConversationMeta"]).toEqual([expect.objectContaining({ agentSlug: "helper", title: state.sealedTitle })]));
    expect(state.titleOf).toEqual(["s1"]);
  });

  it("is sealed when the user renames the chat", async () => {
    state.tables["ChatMessage"] = [{ id: "m-1", conversationId: "chat-a", agentSlug: "helper", userId: "user-a", orgId: "org-1", role: "user" }];
    const out = await call("PATCH", "/helper/chat/chat-a", { title: "  Launch plan " });
    const marker = `⟦ref:r_${"t".repeat(24)}⟧`;
    expect(out).toMatchObject({ success: true, data: { title: marker } });
    expect(state.sealed).toEqual([[{ orgId: "org-1", userId: "user-a", conversationId: "chat-a" }, ["Launch plan"], "title"]]);
    expect(state.tables["ChatConversationMeta"]).toEqual([expect.objectContaining({ agentSlug: "helper", title: marker })]);
  });

  it("is opened with the other titles of a list, each chat on its own", async () => {
    const ref = (c: string) => `r_${c.repeat(24)}`;
    const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url");
    const key = { id: "key-1", publicKey: point };
    state.tables["Conversation"]!.push(
      { id: "chat-b", ownerUserId: "user-b", orgId: "org-1", kind: "direct" },
      { id: "chat-c", ownerUserId: "user-a", orgId: "org-1", kind: "direct" },
      { id: "chat-d", ownerUserId: "user-a", orgId: "org-1", kind: "direct" },
    );
    state.tables["ChatMessage"] = ["chat-a", "chat-b", "chat-d"].map((conversationId) => ({ id: `m-${conversationId}`, conversationId, agentSlug: "helper", userId: "user-a", orgId: "org-1" }));
    const chat = (conversationId: string, c: string, deviceSignature = "dev.ok.sig") => ({ agentSlug: "helper", conversationId, ref: ref(c), deviceSignature });
    // Someone else's chat, one with no messages of the caller's, and one whose signature is refused.
    const chats = [chat("chat-b", "b"), chat("chat-a", "a"), chat("chat-c", "c"), chat("chat-d", "d", "dev.bad.sig")];
    expect(await call("POST", "/conversations/open", { key, chats })).toEqual({ success: true, data: { chats: [{}, { epk: "e", items: { [ref("a")]: "box" } }, {}, {}] } });
    expect(state.opened.map(([scope, refs]) => [scope, refs])).toEqual(expect.arrayContaining([["scope:chat-a:ag-1:org-1", [ref("a")]], ["scope:chat-d:ag-1:org-1", [ref("d")]]]));
    expect(state.opened).toHaveLength(2);
    expect(await call("POST", "/conversations/open", { key, chats: [{ ...chats[1], ref: "nope" }] })).toMatchObject({ success: false });
  });
});

describe("a chat run's result", () => {
  it("knows the turn's command from its binding, never its text (the stored task is a marker)", async () => {
    await call("POST", "/helper/chat", { conversationId: "chat-a", message: "/design a landing page" });
    expect(state.bound).toEqual([expect.objectContaining({ command: "/design" })]);
    expect(JSON.stringify(state.bound)).not.toContain("landing page");
  });

  it("is stored as it came and sent to the stream as delivered", async () => {
    const marker = `⟦ref:r_${"a".repeat(24)}⟧`;
    const finalize = vi.spyOn(agentRunRepository, "finalize").mockResolvedValue(undefined as never);
    const stored = { sessionId: "s1", status: "completed", result: marker, parts: [{ type: "text", id: "1:0", text: marker }] };
    const delivered = { ...stored, result: "The answer", parts: [{ type: "text", id: "1:0", text: "The answer" }] };
    const out = await runAs(A, () => handleAgentChatCallback("s1", { slug: "helper", convId: "chat-a", callbackId: "cb-1" }, stored, delivered));
    await runAs(A, async () => out.after?.());
    expect(finalize).toHaveBeenCalledWith("s1", expect.objectContaining({ result: marker }));
    expect(state.tables["ChatMessage"]).toEqual([expect.objectContaining({ role: "assistant", content: marker, parts: stored.parts })]);
    expect(state.published.filter((e) => e["kind"] === "result")).toEqual([expect.objectContaining({ content: marker, shown: { content: "The answer", parts: delivered.parts } })]);
  });

  it("is stored for an agent admin's app run with an agent only they reach as admin, and for no one else", async () => {
    vi.spyOn(agentRepository, "findBySlugVisibleTo").mockResolvedValue(null);
    vi.spyOn(agentRunRepository, "finalize").mockResolvedValue(undefined as never);
    state.tables["Agent"] = [{ id: "ag-1", slug: "helper", orgId: "org-1", scope: "personal" }];
    state.conversationId = "app_x_1_default";
    state.tables["Conversation"]!.push({ id: state.conversationId, ownerUserId: "user-a", orgId: "org-1", kind: "app" });
    const marker = `⟦ref:r_${"a".repeat(24)}⟧`;
    const deliver = async (sid: string) => {
      const body = { sessionId: sid, status: "completed", result: marker };
      const out = await runAs(A, () => handleAgentChatCallback(sid, { slug: "helper", convId: state.conversationId, callbackId: "cb-1" }, body, body));
      await runAs(A, async () => out.after?.());
      return state.tables["ChatMessage"] ?? [];
    };
    expect(await deliver("s-member")).toEqual([]);
    state.admin = true;
    expect(await deliver("s-admin")).toEqual([expect.objectContaining({ role: "assistant", content: marker, status: "completed" })]);
  });
});
