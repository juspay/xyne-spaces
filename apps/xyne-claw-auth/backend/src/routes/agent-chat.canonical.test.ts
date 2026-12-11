import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/**
 * POST /claw/api/v1/agent-chat/:slug/chat — the canonical run-start path,
 * exercised through the REAL route.
 *
 * This route had no test at all. Everything below drives the actual handler
 * (`router.handle(req, res, …)`, the same way run-stream.local-harness.test.ts
 * does) and asserts on what reached the run layer, so the wiring is under test
 * rather than a transcribed request body.
 *
 * Only the edges are stubbed: the data layer, the outbound run call, and the
 * verified-user accessor. Agent resolution, the invocation whitelist, attachment
 * ownership, the run-id/AgentRun lifecycle and the boundary all run for real.
 */

const state = vi.hoisted(() => ({
  /** The credential-verified user. */
  who: { userId: "u-1", orgId: "org-1", via: "session" } as
    | { userId: string; orgId?: string; via: string }
    | undefined,
  /** false => findBySlugVisibleTo returns nothing. */
  agentVisible: true,
  /** false => isAgentInvocableBy refuses. */
  invocable: true,
  /** false => the named attachments are not the caller's. */
  attachmentsOwned: true,
  /** true => the AgentRun row cannot be written. */
  runRecordFails: false,
}));

const agentRow = (slug: string) => ({
  id: "agent-1",
  slug,
  orgId: "org-1",
  name: "Helper",
  description: "",
  config: null,
  systemPrompt: null,
  delegationTier: null,
  enabled: true,
});

const probes = vi.hoisted(() => ({
  /** What reached the run layer. */
  startRun: [] as Array<Record<string, unknown>>,
  /** AgentRun rows written, in order, with the dispatch interleaved. */
  runStarts: [] as Array<Record<string, unknown>>,
  order: [] as string[],
  messageUpdates: [] as Array<Record<string, unknown>>,
  /** What reached the live bus (what a T-08 reader would be fanned). */
  busEvents: [] as Array<Record<string, unknown>>,
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.invalid",
    xyneClawUrl: "http://claw.local",
    spacesAppUrl: "https://spaces.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    xyneClawS2sKey: "k",
    clawSseTransport: false,
    liveToolCallsEnabled: true,
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 1,
    runRecoveryTimeoutMs: 1000,
    runRecoveryBackoffMs: 10,
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace-1",
}));

vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: (_q: unknown, _s: unknown, n: () => void) => n(),
  requireUserAuth: (_q: unknown, _s: unknown, n: () => void) => n(),
  requireClawAdmin: (_q: unknown, _s: unknown, n: () => void) => n(),
  requireRuntime: (_q: unknown, _s: unknown, n: () => void) => n(),
  requireResultToken: () => (_q: unknown, _s: unknown, n: () => void) => n(),
  verifiedUser: vi.fn(() => state.who),
  getRequesterId: vi.fn(() => state.who?.userId),
  getRequesterAliases: vi.fn(() => []),
  getOrgId: vi.fn(() => state.who?.orgId),
}));

vi.mock("xyne-claw-shared", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  isAgentInvocableBy: vi.fn(() => state.invocable),
}));

vi.mock("../repositories/index.js", () => {
  const explicit: Record<string, unknown> = {
    agentRepository: {
      findBySlugVisibleTo: vi.fn(async (slug: string) => (state.agentVisible ? agentRow(slug) : null)),
      findBySlug: vi.fn(async (slug: string) => agentRow(slug)),
      findBySlugWithRelations: vi.fn(async (slug: string) => ({ ...agentRow(slug), skills: [], owner: null })),
    },
    chatAttachmentRepository: {
      findManyByIdsForUser: vi.fn(async (ids: string[]) => (state.attachmentsOwned ? ids.map((id) => ({ id })) : [])),
      linkToMessage: vi.fn(async () => ({})),
    },
    chatMessageRepository: {
      create: vi.fn(async () => ({ id: "msg-1" })),
      update: vi.fn(async (_id: string, data: Record<string, unknown>) => {
        probes.messageUpdates.push(data);
        return { id: "msg-1" };
      }),
      findByConversation: vi.fn(async () => []),
      latestMessageId: vi.fn(async () => null),
    },
    userProviderCredentialsRepository: { listByUser: vi.fn(async () => []) },
    agentProviderCredentialsRepository: { listByAgent: vi.fn(async () => []) },
    agentRunRepository: {
      start: vi.fn(async (args: Record<string, unknown>) => {
        if (state.runRecordFails) throw new Error("db down");
        probes.runStarts.push(args);
        probes.order.push("run-row-written");
        return {};
      }),
      finalize: vi.fn(async () => ({})),
      findBySessionId: vi.fn(async () => null),
    },
  };
  // Every named repo falls back to an auto-stub for methods this suite does not
  // care about, so adding a call elsewhere in the route does not break it.
  const stub = () => vi.fn(async () => null);
  const withFallback = (o: Record<string, unknown>) =>
    new Proxy(o, { get: (t, k: string) => (k in t ? t[k] : stub()), has: () => true });
  const wrapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(explicit)) {
    wrapped[k] = v && typeof v === "object" ? withFallback(v as Record<string, unknown>) : v;
  }
  const empty = withFallback({});
  return new Proxy(wrapped, { get: (t, k: string) => (k in t ? t[k] : empty), has: () => true });
});

vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    probes.startRun.push({ body, who });
    probes.order.push("dispatched");
    return { ok: true, sessionId: String(body["sessionId"] ?? "sess-1") };
  }),
  consumeRunStream: vi.fn(async () => ({ ok: true })),
  cancelRun: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/agent-provider-config.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })),
}));
vi.mock("../lib/provider-resolution.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveProvidersForDispatch: vi.fn(async () => ({
    runtimeProviderOrder: [],
    providerConfigs: {},
    resolvedParentProvider: undefined,
    subagentProviderMode: "inherit",
    providerScope: {},
    userDeferredToAgent: false,
    agentProviderOrder: [],
    mentionSpeed: "default",
  })),
}));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("../lib/provider-credential-vault.js", () => ({ openProviderSecret: vi.fn(async () => null) }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../redis.js", () => {
  const conn = () =>
    new Proxy(
      {
        subscribe: vi.fn(async () => undefined),
        unsubscribe: vi.fn(async () => undefined),
        on: vi.fn(),
        off: vi.fn(),
        once: vi.fn(),
        removeListener: vi.fn(),
        quit: vi.fn(async () => undefined),
        duplicate: () => conn(),
        publish: vi.fn(async () => 0),
      } as Record<string, unknown>,
      { get: (t, k: string) => (k in t ? t[k] : vi.fn(async () => null)), has: () => true },
    );
  return { redisService: { getConnection: conn, getSubscriber: conn, duplicate: conn } };
});
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/s"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));
vi.mock("../surfaces/messaging/plugin.js", () => ({
  MESSAGING_CHANNEL_KEYS: ["whatsapp", "whatsapp-cloud"],
  isMessagingChannelKey: (v: unknown) => v === "whatsapp" || v === "whatsapp-cloud",
}));

vi.mock("../lib/live-conversation-bus.js", () => ({
  publishLiveEvent: vi.fn((conversationId: string, evt: Record<string, unknown>) => {
    probes.busEvents.push({ conversationId, ...evt });
  }),
  subscribeLive: vi.fn(() => () => undefined),
}));
vi.mock("../lib/live-delta-coalescer.js", () => ({
  pushDelta: vi.fn(),
  pushToolPart: vi.fn(),
  endDeltaCoalescer: vi.fn(),
  flushDeltaCoalescer: vi.fn(async () => undefined),
  liveUserIdForSession: vi.fn(async () => "u-1"),
}));

const { agentChatRouter, agentChatInternalRouter } = await import("./agent-chat.js");

function handle(req: Request, res: Response): void {
  (agentChatRouter as unknown as {
    handle: (r: Request, s: Response, n: (e?: unknown) => void) => void;
  }).handle(req, res, () => {});
}

interface Capture {
  statuses: number[];
  payloads: unknown[];
  frames: Array<{ event: string; data: Record<string, unknown> }>;
  ended: Promise<void>;
}

function makeResponse(): { res: Response; capture: Capture } {
  const statuses: number[] = [];
  const payloads: unknown[] = [];
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((r) => {
    resolveEnded = r;
  });
  const res = {
    writeHead: vi.fn(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => {
      const m = /^event: ([^\n]+)\ndata: ([\s\S]*)\n\n$/.exec(chunk);
      if (m?.[1] && m[2]) frames.push({ event: m[1], data: JSON.parse(m[2]) as Record<string, unknown> });
      return true;
    }),
    end: vi.fn(() => {
      resolveEnded();
    }),
    status: vi.fn(function status(this: Response, code: number) {
      statuses.push(code);
      return this;
    }),
    json: vi.fn(function json(this: Response, body: unknown) {
      payloads.push(body);
      resolveEnded();
      return this;
    }),
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    locals: {},
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as Response;
  return { res, capture: { statuses, payloads, frames, ended } };
}

function makeRequest(body: Record<string, unknown>): Request {
  return {
    method: "POST",
    url: "/helper/chat",
    originalUrl: "/claw/api/v1/agent-chat/helper/chat",
    baseUrl: "",
    headers: { "x-org-id": "org-1", "x-user-id": "u-1" },
    query: {},
    params: {},
    body,
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as Request;
}

const CHAT = { message: "do the thing", conversationId: "conv-1" };

/** Drive the route and let its async tail settle. */
async function chat(body: Record<string, unknown> = CHAT) {
  const { res, capture } = makeResponse();
  handle(makeRequest(body), res);
  const count = () => probes.startRun.length + capture.statuses.length + probes.messageUpdates.length;
  for (let quiet = 0, waited = 0; quiet < 3 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return capture;
}

beforeEach(() => {
  probes.startRun.length = 0;
  probes.runStarts.length = 0;
  probes.order.length = 0;
  probes.messageUpdates.length = 0;
  probes.busEvents.length = 0;
  state.who = { userId: "u-1", orgId: "org-1", via: "session" };
  state.agentVisible = true;
  state.invocable = true;
  state.attachmentsOwned = true;
  state.runRecordFails = false;
});

describe("a chat turn goes through the canonical run-start path", () => {
  it("writes ONE run row and dispatches under that same id", async () => {
    await chat();
    expect(probes.runStarts).toHaveLength(1);
    expect(probes.startRun).toHaveLength(1);
    const row = probes.runStarts[0]!;
    const sent = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(row["triggerSource"]).toBe("chat");
    expect(sent["sessionId"]).toBe(row["sessionId"]);
  });

  it("records the run BEFORE it dispatches", async () => {
    await chat();
    expect(probes.order[0]).toBe("run-row-written");
    expect(probes.order).toContain("dispatched");
  });

  it("carries a sealed spacesChat actor", async () => {
    await chat();
    const who = probes.startRun[0]!["who"] as Record<string, unknown>;
    expect(who["actor"]).toMatchObject({ kind: "spacesChat", userId: "u-1", orgId: "org-1" });
  });

  it("sends no identity in the body — it travels as the subject", async () => {
    await chat();
    const sent = probes.startRun[0]!["body"] as Record<string, unknown>;
    for (const f of ["userId", "userName", "userEmail", "orgId", "workspaceId"]) {
      expect(sent[f]).toBeUndefined();
    }
  });
});

describe("authorization the canonical path now applies to this route", () => {
  it("refuses an agent the caller may not see, and starts nothing", async () => {
    state.agentVisible = false;
    const capture = await chat();
    expect(capture.statuses).toContain(404);
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runStarts).toHaveLength(0);
  });

  it("refuses an agent the owner has not whitelisted", async () => {
    state.invocable = false;
    const capture = await chat();
    expect(capture.statuses).toContain(403);
    expect(probes.startRun).toHaveLength(0);
  });

  it("starts nothing when the run row cannot be written", async () => {
    // A turn whose run cannot be recorded must not run.
    state.runRecordFails = true;
    await chat();
    expect(probes.startRun).toHaveLength(0);
    expect(probes.messageUpdates.some((u) => u["status"] === "failed")).toBe(true);
  });
});

describe("the internal progress handler feeds the T-08 bus (driving-frame parity)", () => {
  function progress(body: Record<string, unknown>) {
    const { res, capture } = makeResponse();
    (agentChatInternalRouter as unknown as {
      handle: (r: Request, s: Response, n: (e?: unknown) => void) => void;
    }).handle(
      {
        method: "POST",
        url: "/helper/chat/conv-1/progress",
        originalUrl: "/claw/api/v1/internal/agent-chat/helper/chat/conv-1/progress",
        baseUrl: "",
        headers: {},
        query: {},
        params: {},
        body: { sessionId: "sess-1", ...body },
        on: vi.fn(),
        once: vi.fn(),
        removeListener: vi.fn(),
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as Request,
      res,
      () => {},
    );
    return capture;
  }

  async function settled() {
    const count = () => probes.busEvents.length;
    for (let quiet = 0, waited = 0; quiet < 3 && waited < 1500; waited += 20) {
      const before = count();
      await new Promise((r) => setTimeout(r, 20));
      quiet = count() === before ? quiet + 1 : 0;
    }
  }

  it("publishes a plan event for a todos body — the frame agent-chat's handler used to drop", async () => {
    progress({ todos: [{ text: "step 1" }], planTitle: "The plan" });
    await settled();
    const plan = probes.busEvents.find((e) => e["type"] === "plan");
    expect(plan).toMatchObject({ conversationId: "conv-1", userId: "u-1", todos: [{ text: "step 1" }], title: "The plan" });
  });

  it("publishes an attachment ANNOUNCEMENT without the bytes", async () => {
    progress({ attachment: { fileName: "deck.pptx", mimeType: "application/x", data: "A".repeat(4000) } });
    await settled();
    const att = probes.busEvents.find((e) => e["type"] === "attachment");
    expect(att).toMatchObject({ conversationId: "conv-1", userId: "u-1" });
    expect((att!["attachment"] as Record<string, unknown>)["fileName"]).toBe("deck.pptx");
    expect((att!["attachment"] as Record<string, unknown>)["sizeBytes"]).toBe(3000);
    // the base64 itself must never ride the bus
    expect(JSON.stringify(att)).not.toContain("AAAA");
  });

  it("publishes a debug event (the READER side gates who sees it)", async () => {
    progress({ debugEvent: { kind: "session_start" } });
    await settled();
    expect(probes.busEvents.find((e) => e["type"] === "debug")).toMatchObject({
      conversationId: "conv-1",
      debugEvent: { kind: "session_start" },
    });
  });

  it("still publishes the label events it always did", async () => {
    progress({ toolLabel: "Searching…" });
    await settled();
    expect(probes.busEvents.find((e) => e["type"] === "label")).toMatchObject({ toolLabel: "Searching…" });
  });
});

describe("late follow-ups for a v2 run (conversation-scoped ingestion)", () => {
  function postFollowUps(body: Record<string, unknown>) {
    const { res, capture } = makeResponse();
    (agentChatInternalRouter as unknown as {
      handle: (r: Request, s: Response, n: (e?: unknown) => void) => void;
    }).handle(
      {
        method: "POST",
        url: "/helper/chat/conv-1/callback/follow-ups?assistantMessageId=amsg-9",
        originalUrl: "/claw/api/v1/internal/agent-chat/helper/chat/conv-1/callback/follow-ups",
        baseUrl: "",
        headers: {},
        query: { assistantMessageId: "amsg-9" },
        params: {},
        body,
        on: vi.fn(),
        once: vi.fn(),
        removeListener: vi.fn(),
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as Request,
      res,
      () => {},
    );
    return capture;
  }

  it("persists the suggestions and publishes a follow_ups bus event", async () => {
    const capture = postFollowUps({
      sessionId: "sess-1",
      // Exactly three — the parser pins the count (follow-up-suggestions.ts:106).
      suggestions: ["Try the next step?", "Want a summary?", "Compare the options?"],
      startedAt: new Date(0).toISOString(),
      completedAt: new Date(1).toISOString(),
      enabledByV2Flag: true,
      outcome: "delivered_late",
    });
    const started = Date.now();
    while (!probes.busEvents.some((e) => e["type"] === "follow_ups") && Date.now() - started < 1500) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const evt = probes.busEvents.find((e) => e["type"] === "follow_ups");
    expect(evt).toMatchObject({
      conversationId: "conv-1",
      userId: "u-1",
      // Exactly three — the parser pins the count (follow-up-suggestions.ts:106).
      suggestions: ["Try the next step?", "Want a summary?", "Compare the options?"],
      messageId: "amsg-9",
    });
    void capture;
  });

  it("400s a payload the contract does not recognise, and publishes nothing", async () => {
    const before = probes.busEvents.length;
    const capture = postFollowUps({ nonsense: true });
    const started = Date.now();
    while (capture.statuses.length === 0 && Date.now() - started < 1500) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(capture.statuses).toContain(400);
    expect(probes.busEvents.length).toBe(before);
  });
});
