import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A sealed chat's title through agent-chat.ts: asked for, passed to the run, and kept when it ends. */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  redis: new Map<string, string>(),
  runs: [] as Array<{ browser: { signed?: unknown } }>,
  sealedTitle: undefined as string | undefined,
  titleOf: [] as string[],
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
      publish: async () => 1,
      duplicate: () => ({ subscribe: async () => 1, on: () => undefined }),
    }),
  },
}));
vi.mock("../acl/policies/agent.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invoke: async () => ({ ok: true as const, value: { id: "ag-1", slug: "helper", orgId: "org-1", config: {} } }),
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  credentialIntakeKey: async () => ({ keyId: "k1", publicKey: "cHVi" }),
  sealedTitleOf: async (sessionId: string) => (state.titleOf.push(sessionId), state.sealedTitle),
}));
vi.mock("../lib/turn-text.js", async (importOriginal) => ({ ...(await importOriginal<object>()), turnRunsOnDevice: async () => false, textShouldBeSealed: async () => false }));
vi.mock("../lib/callback-binding.js", () => ({
  bindRun: async () => undefined,
  boundRun: async (_stream: string, sid: string) => ({ sid, userId: "user-a", orgId: "org-1", conversationId: "chat-a", agentSlug: "helper" }),
}));
vi.mock("../lib/run-control.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runFor: async (_body: unknown, opts: { browser: { signed?: unknown } }) => (state.runs.push(opts), { ok: false, error: "stop here" }),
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
const { agentRepository } = await import("../repositories/index.js");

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

const meta = (title: string | null) => ({ conversationId: "chat-a", userId: "user-a", agentSlug: "helper", orgId: "org-1", title, pinned: false });

beforeEach(() => {
  state.redis.clear();
  state.runs.length = 0;
  state.titleOf.length = 0;
  state.sealedTitle = undefined;
  state.tables = { Conversation: [{ id: "chat-a", ownerUserId: "user-a", orgId: "org-1", kind: "direct" }] };
  vi.spyOn(agentRepository, "findBySlugVisibleTo").mockResolvedValue({ id: "ag-1", slug: "helper", orgId: "org-1", config: {} } as never);
});

describe("a sealed chat's title", () => {
  it("task-intake says untitled until the chat has a title", async () => {
    const intake = async () => (await call("GET", "/helper/task-intake?conversation=chat-a"))["data"];
    expect(await intake()).toMatchObject({ keyId: "k1", untitled: true });
    state.tables["ChatConversationMeta"] = [meta("Launch plan")];
    expect(await intake()).not.toHaveProperty("untitled");
  });

  it("the run is started with the title request the browser signed", async () => {
    const sealedTask = { keyId: "k1", epk: "ZXBr", sealed: "Ym94" };
    await call("POST", "/helper/chat", { conversationId: "chat-a", sealedTask, title: true });
    expect(state.runs.map((r) => r.browser.signed)).toEqual([{ sealedTask, title: true }]);
  });

  it.each(["completed", "cancelled"])("a run that ended %s gives the chat the title made for it", async (status) => {
    state.sealedTitle = `⟦ref:r_${"a".repeat(24)}⟧`;
    const out = await runAs(A, () => handleAgentChatCallback("s1", { slug: "helper", convId: "chat-a", callbackId: "cb-1" }, { sessionId: "s1", status, result: "" }));
    await runAs(A, async () => out.after?.());
    await vi.waitFor(() => expect(state.tables["ChatConversationMeta"]).toEqual([expect.objectContaining({ agentSlug: "helper", title: state.sealedTitle })]));
    expect(state.titleOf).toEqual(["s1"]);
  });
});
