/**
 *
 * Human explanation of this file :
 *
 * The first route-level test for the chat surface. It drives the real Express
 * router with a hand-built req/res pair and asserts on WHICH PATH a request
 * takes, not on what the agent eventually says.
 *
 * Two things about this harness are easy to get wrong :
 *
 * 1. The chat route answers with an SSE stream, not JSON. It calls
 *    `res.writeHead(200, ...)` and then keeps the connection open — `end()`
 *    is never reached. So the helper below settles on `writeHead`, and a test
 *    that needs to observe work happening AFTER the headers go out has to let
 *    the handler continue first.
 *
 * 2. Attached-context turns resolve Spaces credentials before they reach the
 *    logic under test. `getSpacesAuthForUser` is stubbed for that reason — an
 *    unstubbed one makes those requests fail with 401 long before the branch
 *    being tested, and the test then passes for the wrong reason.
 *
 * What it covers: that a body-supplied user id is only honoured for a verified
 * service caller, and that a conversation belonging to someone else is
 * refused.
 *
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({
  requesterId: undefined as string | undefined,
  orgId: undefined as string | undefined,
  ownership: { exists: false, owned: false } as { exists: boolean; owned: boolean },
  ownershipCalls: [] as Array<{ conversationId: string; userIds: string | string[] }>,
  agent: null as Record<string, unknown> | null,
  errors: [] as string[],
  attachedItems: [] as unknown[],
  contextPayload: { contextFiles: [] } as { promptPrefix?: string; contextFiles: Array<{ path: string; content: string }> },
  contextThrows: false,
  harnessResolveCalls: 0,
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({
    error: (...args: unknown[]) => void state.errors.push(args.map(String).join(" ")),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  loggerContext: { run: <T,>(_c: unknown, fn: () => T) => fn() },
  createTraceId: () => "trace-test",
  withLogContext: <T,>(_c: unknown, fn: () => T) => fn(),
  setLogContext: vi.fn(),
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    xyneClawS2sKey: "s2s-secret",
    internalUrl: "http://auth.local",
    xyneClawUrl: "http://claw.local",
    spacesInternalUrl: "http://spaces.local",
    spacesBackendUrl: "http://spaces.local",
    encryptionKey: Buffer.alloc(32, 7),
    clawSseTransport: false,
    localHarnessEnabled: false,
    liveToolCallsEnabled: false,
    defaultAgentSlug: "assistant",
  },
}));

vi.mock("../middleware/require-auth.js", () => ({
  s2sKeyMatches: (v: unknown) => v === "s2s-secret",
}));

vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: () => state.requesterId,
  getOrgId: () => state.orgId,
  getAgentEditAccess: vi.fn(async () => ({ canEdit: false })),
  isClawAdmin: vi.fn(async () => false),
}));

vi.mock("../middleware/pin-user-id-param.js", () => ({
  matchesAuthenticatedUserId: () => false,
  getRequesterAliases: () => (state.requesterId ? [state.requesterId] : []),
}));

vi.mock("../repositories/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  agentRepository: {
    findBySlugVisibleTo: vi.fn(async () => state.agent),
    findBySlug: vi.fn(async () => state.agent),
  },
  chatMessageRepository: {
    conversationOwnership: vi.fn(async (conversationId: string, userIds: string | string[]) => {
      state.ownershipCalls.push({ conversationId, userIds });
      return state.ownership;
    }),
    create: vi.fn(async () => ({})),
    findByConversation: vi.fn(async () => []),
    findByConversationAndAgent: vi.fn(async () => []),
    latestLocalFolderContext: vi.fn(async () => null),
  },
  agentRunRepository: { start: vi.fn(async () => ({})), findBySessionId: vi.fn(async () => null) },
  chatAttachmentRepository: { linkToMessage: vi.fn(async () => ({})) },
  userRoleRepository: { findByUserAndRole: vi.fn(async () => null) },
  userAgentConfigRepository: { findByUserAndAgent: vi.fn(async () => null) },
  localHarnessRepository: { findBySessionId: vi.fn(async () => null), cancelRun: vi.fn(async () => false) },
  localHarnessSessionRepository: { clearForConversation: vi.fn(async () => 0) },
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: vi.fn(async () => state.agent), findFirst: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => ({ name: "U", email: "u@example.com", orgId: "org-1" })) },
    agentRun: { findFirst: vi.fn(async () => null) },
  },
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: vi.fn(async () => null),
      set: vi.fn(async () => "OK"),
      publish: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
      subscribe: vi.fn(async () => undefined),
      on: vi.fn(),
    }),
  },
}));

vi.mock("../services/storageService.js", () => ({
  gcsService: { uploadFile: vi.fn(async () => undefined), getSignedUrl: vi.fn(async () => "http://x") },
}));

// resolveSpacesAuth() prefers this live read and returns early on a hit, so a
// stub here keeps attached-context runs from 401-ing before the harness gate.
vi.mock("../lib/spaces-db.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSpacesAuthForUser: vi.fn(async () => ({ token: "spaces-token", sessionId: "sess-1", workspaceId: "ws-1" })),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
  requestWorkspaceHint: vi.fn(() => "ws-1"),
}));

vi.mock("../services/agentChatContextService.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  normalizeAttachedContext: vi.fn(() => ({ items: state.attachedItems, localFolders: [] })),
  buildAttachedContextPayload: vi.fn(async () => {
    if (state.contextThrows) throw new Error("resolve failed");
    return state.contextPayload;
  }),
}));

vi.mock("../lib/local-harness.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveLocalHarnessTarget: vi.fn(async () => {
    state.harnessResolveCalls += 1;
    return undefined;
  }),
  resolveLocalHarnessTargetForProvider: vi.fn(async () => {
    state.harnessResolveCalls += 1;
    return undefined;
  }),
}));

const { agentChatRouter } = await import("./agent-chat.js");

type Result = { status: number; body: Record<string, unknown> };

function post(path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method: "POST",
      url: path,
      originalUrl: `/claw/api/v1/agent-chat${path}`,
      baseUrl: "/claw/api/v1/agent-chat",
      headers: { "content-type": "application/json", ...headers },
      body,
      params: {},
      query: {},
      ip: "127.0.0.1",
      socket: { remoteAddress: "127.0.0.1" },
      on: vi.fn(),
    } as unknown as Request;
    let settled = false;
    const settle = (r: Result) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const res = {
      locals: {},
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: Record<string, unknown>) {
        settle({ status: statusCode, body: payload });
        return this;
      },
      // The chat route commits its success path as an SSE stream and keeps it
      // open, so writeHead is the only reliable settle point. Work that runs
      // AFTER the headers (the harness gate) needs drainHandler() below.
      writeHead(code: number) {
        settle({ status: code, body: {} });
        return this;
      },
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      flushHeaders: vi.fn(),
      on: vi.fn(),
    } as unknown as Response;
    (agentChatRouter as unknown as {
      handle: (r: Request, s: Response, n: (e?: unknown) => void) => void;
    }).handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: {} })));
  });
}

/** The chat handler keeps streaming after writeHead; let its continuation run
 *  so post-header decisions (the local-harness gate) are observable. Every
 *  dependency it awaits is mocked and resolves immediately. */
async function drainHandler(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  state.requesterId = undefined;
  state.orgId = undefined;
  state.ownership = { exists: false, owned: false };
  state.ownershipCalls = [];
  state.errors = [];
  state.attachedItems = [];
  state.contextPayload = { contextFiles: [] };
  state.contextThrows = false;
  state.harnessResolveCalls = 0;
  state.agent = {
    id: "agent-id",
    slug: "pokemon-dex",
    name: "Pokemon Dex",
    systemPrompt: "p",
    modelId: null,
    config: {},
    orgId: "org-1",
    enabled: true,
    skills: [],
    spacesAppId: null,
  };
});

describe("CA-065 — body userId is only honoured for verified S2S callers", () => {
  const sites: Array<[string, string, (actingUserId: string) => Record<string, unknown>]> = [
    ["POST /:slug/chat", "/pokemon-dex/chat", () => ({ message: "hi" })],
    ["POST /:slug/chat/cancel", "/pokemon-dex/chat/cancel", () => ({ sessionId: "s-1" })],
    [
      "POST /:slug/chat/approve-action",
      "/pokemon-dex/chat/approve-action",
      (actingUserId) => ({
        pendingAction: { serverType: "xyne-spaces", tool: "post", userId: actingUserId, signature: "sig" },
        conversationId: "c-1",
      }),
    ],
  ];

  for (const [label, path, build] of sites) {
    it(`${label} refuses a body userId with no credential`, async () => {
      const res = await post(path, { ...build("victim-user"), userId: "victim-user" });
      expect([400, 401]).toContain(res.status);
      expect(String(res.body["error"])).toContain("userId");
    });

    it(`${label} accepts a body userId from a verified S2S caller`, async () => {
      const res = await post(
        path,
        { ...build("svc-acted-user"), userId: "svc-acted-user" },
        { "x-s2s-key": "s2s-secret" },
      );
      expect([400, 401]).not.toContain(res.status);
    });

    it(`${label} ignores a body userId when a verified identity is present`, async () => {
      state.requesterId = "real-user";
      state.orgId = "org-1";
      const res = await post(path, { ...build("real-user"), userId: "victim-user" });
      expect([400, 401]).not.toContain(res.status);
    });
  }

  it("refuses a body userId when the s2s key is wrong", async () => {
    const res = await post("/pokemon-dex/chat", { message: "hi", userId: "victim" }, { "x-s2s-key": "wrong" });
    expect([400, 401]).toContain(res.status);
  });
});

describe("CA-061 — conversation ownership on POST /:slug/chat", () => {
  beforeEach(() => {
    state.requesterId = "real-user";
    state.orgId = "org-1";
  });

  it("rejects a conversationId owned by another user", async () => {
    state.ownership = { exists: true, owned: false };
    const res = await post("/pokemon-dex/chat", { message: "hi", conversationId: "someone-elses" });
    expect(state.errors).toEqual([]);
    expect(res.status).toBe(403);
    expect(String(res.body["error"])).toContain("access to this conversation");
  });

  it("allows a conversationId the caller owns", async () => {
    state.ownership = { exists: true, owned: true };
    const res = await post("/pokemon-dex/chat", { message: "hi", conversationId: "mine" });
    expect(res.status).not.toBe(403);
  });

  it("allows a brand-new conversationId with no rows (option B)", async () => {
    state.ownership = { exists: false, owned: false };
    const res = await post("/pokemon-dex/chat", { message: "hi", conversationId: "fresh-id" });
    expect(res.status).not.toBe(403);
  });

  it("does not run an ownership query when no conversationId is supplied", async () => {
    await post("/pokemon-dex/chat", { message: "hi" });
    expect(state.ownershipCalls).toHaveLength(0);
  });

  it("checks ownership against the caller's alias set, not the raw body id", async () => {
    state.ownership = { exists: true, owned: true };
    await post("/pokemon-dex/chat", { message: "hi", conversationId: "mine" });
    expect(state.ownershipCalls).toHaveLength(1);
    expect(state.ownershipCalls[0]?.userIds).toContain("real-user");
  });
});

describe("CA-062 — attached context keeps a run on the server", () => {
  const withContext = (body: Record<string, unknown> = {}) =>
    post("/pokemon-dex/chat", { message: "hi", attachedContext: [{ kind: "doc", id: "d1" }], ...body }, { cookie: "x=1" });

  beforeEach(() => {
    state.requesterId = "real-user";
    state.orgId = "org-1";
    state.attachedItems = [{ kind: "doc", id: "d1" }];
  });

  it("refuses the harness when resolution produced contextFiles", async () => {
    state.contextPayload = { promptPrefix: "Context written to /ctx/a.md", contextFiles: [{ path: "/ctx/a.md", content: "x" }] };
    await withContext();
    await drainHandler();
    expect(state.harnessResolveCalls).toBe(0);
  });

  it("allows the harness when context resolved to a prefix with no files", async () => {
    state.contextPayload = { promptPrefix: "Some inline context", contextFiles: [] };
    await withContext();
    await drainHandler();
    expect(state.harnessResolveCalls).toBeGreaterThan(0);
  });

  it("refuses the harness when context resolution returned nothing", async () => {
    state.contextPayload = { contextFiles: [] };
    await withContext();
    await drainHandler();
    expect(state.harnessResolveCalls).toBe(0);
  });

  it("refuses the harness when context resolution threw", async () => {
    state.contextThrows = true;
    await withContext();
    await drainHandler();
    expect(state.harnessResolveCalls).toBe(0);
  });

  it("leaves a run with no attached context on the harness path", async () => {
    state.attachedItems = [];
    await post("/pokemon-dex/chat", { message: "hi" }, { cookie: "x=1" });
    await drainHandler();
    expect(state.harnessResolveCalls).toBeGreaterThan(0);
  });
});

describe("CA-063 — an explicit server-side model pin keeps the turn off the harness", () => {
  beforeEach(() => {
    state.requesterId = "real-user";
    state.orgId = "org-1";
  });

  const pin = (providerOverride: Record<string, unknown> | undefined) =>
    post("/pokemon-dex/chat", { message: "hi", ...(providerOverride ? { providerOverride } : {}) }, { cookie: "x=1" });

  it("skips the harness when the composer pins a litellm model", async () => {
    await pin({ provider: "litellm", model: "gpt-4o" });
    await drainHandler();
    expect(state.harnessResolveCalls).toBe(0);
  });

  it("skips the harness when the composer pins a spaces model", async () => {
    await pin({ provider: "spaces", model: "claude-sonnet" });
    await drainHandler();
    expect(state.harnessResolveCalls).toBe(0);
  });

  it("still uses the harness when a provider is pinned without a model", async () => {
    await pin({ provider: "litellm" });
    await drainHandler();
    expect(state.harnessResolveCalls).toBeGreaterThan(0);
  });

  it("still uses the harness when nothing is pinned", async () => {
    await pin(undefined);
    await drainHandler();
    expect(state.harnessResolveCalls).toBeGreaterThan(0);
  });
});
