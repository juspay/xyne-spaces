import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({
  target: null as null | { provider: string; device: { id: string } },
  dispatchArgs: [] as Array<Record<string, unknown>>,
  fetchBodies: [] as Array<Record<string, unknown>>,
  persisted: [] as Array<Record<string, unknown>>,
  stickyFolder: null as unknown,
  /** The chat's messages before the turn. */
  history: [] as Array<Record<string, unknown>>,
  /** What each session copy was asked with, and its answer. */
  copies: [] as Array<Record<string, unknown>>,
  copyResult: { success: true } as { success: boolean; error?: string },
  messageUpdates: [] as Array<Record<string, unknown>>,
  handoffs: [] as Array<Record<string, unknown>>,
  handoffResult: { handedOff: false, reason: "no_active_run" } as { handedOff: boolean; reason: string },
  /** Args every AgentRun.start received — i.e. the pre-dispatch run rows. */
  runStarts: [] as Array<Record<string, unknown>>,
  /** The runs closed as failed, with why. */
  runsFailed: [] as Array<{ sessionId: string; error: string }>,
  /** Who requireAuth signs in as (acl/principal.ts). */
  principal: { kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" } as { kind: "user"; userId: string; ids: string[]; orgId: string },
  /** Conversation owner rows (acl/policies/conversation.ts). */
  conversations: [] as Array<{ id: string; ownerUserId: string; orgId: string; kind?: string }>,
  invocable: true,
  /** What each run's end told the chat's title (services/chatTitleClient.ts). */
  titled: [] as Array<Record<string, unknown>>,
  /** Ordered trace of the two events whose ORDER is the whole bug. */
  order: [] as string[],
  config: {
    internalUrl: "http://auth.local",
    sessionSigningKey: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    xyneClawS2sKey: "s2s-secret",
    clawSseTransport: false,
    localHarnessEnabled: true,
    localHarnessRunTimeoutMs: 600000,
    liveToolCallsEnabled: false,
    spacesAppUrl: "https://spaces.local",
  },
}));

vi.mock("../config.js", () => ({ CONFIG: state.config }));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
  createTraceId: () => "trace-1",
}));

// The gates set the principal the route's guard and stores act as (acl/principal.ts). Imported
// per call: vi.resetModules gives each test a fresh principal module.
vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: vi.fn(async (req: Request, _res: Response, next: () => void) => {
    const { enterAs } = await import("../acl/principal.js");
    enterAs(req, state.principal, next);
  }),
  requireResultToken: vi.fn(() => async (req: Request, res: Response, next: () => void) => {
    const { enterAs } = await import("../acl/principal.js");
    const sid = (req.body as { sessionId: string }).sessionId;
    res.locals = { resultRun: { sid, uid: "user-1" } };
    enterAs(req, { kind: "run", userId: "user-1", ids: ["user-1"], orgId: "org-1", sessionId: sid, agentSlug: "assistant" }, next);
  }),
  resultRun: (res: Response) => res.locals["resultRun"],
  requireAgentRun: vi.fn(),
}));

// The agent policy is tested on its own; conversation.write runs for real on the rows below.
vi.mock("../acl/policies/agent.js", () => ({ invoke: vi.fn(async () => state.invocable) }));
vi.mock("../acl/policies/attachment.js", () => ({ own: vi.fn(async () => true) }));

// Each stream is bound to the run it starts (lib/callback-binding.ts): the harness result names it.
vi.mock("../lib/callback-binding.js", () => ({
  bindRun: vi.fn(async () => undefined),
  boundRun: vi.fn(async () => ({ sid: "harness-session", userId: "user-1", orgId: "org-1", conversationId: "chat-conv-1", agentSlug: "assistant" })),
}));

vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: vi.fn(() => "user-1"),
  getAgentEditAccess: vi.fn(async () => null),
  isOrgAdmin: vi.fn(async () => false),
  isAgentAdmin: vi.fn(async () => false),
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () => ({
        id: "agent-id",
        orgId: "org-1",
        name: "Assistant",
        description: "",
        config: { providerOrder: ["codex-cli"] },
        systemPrompt: "agent prompt",
      })),
    },
    chatAttachment: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
    conversation: {
      createMany: vi.fn(async ({ data }: { data: Array<{ id: string; ownerUserId: string; orgId: string }> }) => {
        let count = 0;
        for (const row of data) if (!state.conversations.some((c) => c.id === row.id)) (state.conversations.push(row), count++);
        return { count };
      }),
      // The policy's owner lookup (the row of that id, in that org, owned by one of the ids), or
      // whether anyone holds the id at all.
      findFirst: vi.fn(async ({ where }: { where: { id: string; orgId?: string; ownerUserId?: { in: string[] } } }) =>
        state.conversations.find((c) => c.id === where.id && (!where.orgId || c.orgId === where.orgId) && (!where.ownerUserId || where.ownerUserId.in.includes(c.ownerUserId))) ?? null),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.conversations.find((c) => c.id === where.id) ?? null),
    },
  },
}));

vi.mock("../repositories/index.js", () => ({
  chatMessageRepository: {
    create: vi.fn(async () => ({ id: "msg-1" })),
    update: vi.fn(async (_id: string, data: Record<string, unknown>) => {
      state.messageUpdates.push(data);
      return { id: "assistant-1" };
    }),
    forConversation: vi.fn(async () => state.history),
    latestMessageId: vi.fn(async () => null),
    latestLocalFolderContext: vi.fn(async () => state.stickyFolder),
  },
  agentRunRepository: {
    start: vi.fn(async (args: Record<string, unknown>) => {
      state.runStarts.push(args);
      state.order.push("run-row-written");
      return {};
    }),
    finalize: vi.fn(async () => ({})),
    failIfRunning: vi.fn(async (sessionId: string, error: string) => state.runsFailed.push({ sessionId, error })),
    findBySessionId: vi.fn(async () => null),
    appendToolInvocation: vi.fn(async () => ({})),
    updateProgress: vi.fn(async () => ({})),
  },
  chatAttachmentRepository: { linkToMessage: vi.fn(async () => ({})) },
  userAgentConfigRepository: { findByUserAndAgent: vi.fn(async () => null) },
}));

vi.mock("../services/chatTitleClient.js", () => ({ maybeGenerateConversationTitle: vi.fn(async (args: Record<string, unknown>) => void state.titled.push(args)), sealedTurnNamesChat: vi.fn(async () => true) }));

vi.mock("../services/storageService.js", () => ({
  gcsService: { uploadFile: vi.fn(async () => undefined), getFileBuffer: vi.fn(async () => Buffer.alloc(0)) },
}));

vi.mock("../lib/agent-provider-config.js", () => ({
  resolveAgentProviderConfigs: vi.fn(async () => ({ provider: undefined, providerConfigs: {}, providerOrder: [] })),
  agentDefaultSpeed: vi.fn(() => "standard"),
  parseFastModeProfile: vi.fn(() => ({ providers: "" })),
}));

vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));

vi.mock("../lib/sdlc-repository-context.js", () => ({
  resolveSdlcRepositoryForUser: vi.fn(async () => ({ ok: true, repository: undefined })),
}));

vi.mock("../lib/artifact-app-session.js", () => ({ attachArtifactToSessionApp: vi.fn(async () => null) }));

vi.mock("../lib/live-conversation-bus.js", () => ({ publishLiveEvent: vi.fn() }));

vi.mock("../lib/live-delta-coalescer.js", () => ({ pushDelta: vi.fn(), endDeltaCoalescer: vi.fn() }));

vi.mock("../lib/consume-claw-stream.js", () => ({ consumeAlreadyOpenStream: vi.fn(async () => undefined) }));

// The server path starts the run in-process; record the body it would have sent.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>) => {
    state.fetchBodies.push(JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
    return { ok: true, sessionId: "server-session" };
  }),
  openRunStream: vi.fn(),
  cloneSession: vi.fn(async (args: Record<string, unknown>) => (state.copies.push(args), state.copyResult)),
  cancelRun: vi.fn(async () => ({ status: 200, body: { success: true } })),
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      publish: vi.fn(async (channel: string, raw: string) => bus.sent.push({ channel, raw })),
      subscribe: vi.fn(async () => 1),
      on: vi.fn(),
      get: vi.fn(async () => null),
      set: vi.fn(async () => "OK"),
      del: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
      duplicate: () => {
        const channels: string[] = [];
        return {
          subscribe: vi.fn(async (channel: string) => channels.push(channel)),
          on: vi.fn((event: string, fn: (ch: string, raw: string) => void) => void (event === "message" && (bus.hear = (ch, raw) => { if (channels.includes(ch)) fn(ch, raw); }))),
        };
      },
    }),
  },
}));

vi.mock("../lib/run-turn-handoff.js", () => ({
  isTurnControlCommand: vi.fn(() => false),
  awaitTurnHandoff: vi.fn(async (a: Record<string, unknown>) => {
    state.handoffs.push(a);
    state.order.push("handoff");
    if (state.handoffResult.handedOff) (a["onLabel"] as ((l: string) => void) | undefined)?.("Wrapping up the previous reply first…");
    return state.handoffResult;
  }),
}));

vi.mock("../lib/local-harness-continuation.js", () => ({
  planServerContinuation: vi.fn(async () => null),
  planHarnessContinuation: vi.fn(async () => ({ resumeSessionId: null, context: null })),
}));

vi.mock("../lib/local-harness.js", () => ({
  resolveLocalHarnessTarget: vi.fn(async () => state.target ?? undefined),
  resolveLocalHarnessTargetForProvider: vi.fn(async (_userId: string, provider: string) =>
    state.target && state.target.provider === provider ? state.target : undefined,
  ),
  dispatchLocalHarnessRun: vi.fn(async (args: Record<string, unknown>) => {
    state.dispatchArgs.push(args);
    return { sessionId: "harness-session", runId: "harness-run" };
  }),
  pinnedModelForProvider: vi.fn(() => null),
  resolveLocalSandbox: vi.fn(async (command: string) => ({
    command: `/${command}`,
    instruction: "sandbox instruction",
    skills: [{ name: "design-skills/design-brief/SKILL.md", content: "# brief" }],
  })),
  localHarnessProviderLabel: vi.fn((p: string) => (p === "codex-cli" ? "Codex CLI" : p)),
}));

/** This pod's subscription to the stream events. */
const bus = vi.hoisted(() => ({ hear: (() => undefined) as (channel: string, raw: string) => void, sent: [] as Array<{ channel: string; raw: string }> }));

interface Capture {
  frames: Array<{ event: string; data: Record<string, unknown> }>;
  ended: Promise<void>;
}

function makeResponse(): { res: Response; capture: Capture } {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  let resolveEnded: () => void = () => {};
  const ended = new Promise<void>((r) => { resolveEnded = r; });
  const res = {
    writeHead: vi.fn(),
    write: vi.fn((chunk: string) => {
      const match = /^event: ([^\n]+)\ndata: ([\s\S]*)\n\n$/.exec(chunk);
      if (match?.[1] && match[2]) frames.push({ event: match[1], data: JSON.parse(match[2]) as Record<string, unknown> });
      return true;
    }),
    end: vi.fn(() => { resolveEnded(); }),
    status: vi.fn(function status(this: Response) { return this; }),
    json: vi.fn(function json(this: Response) { resolveEnded(); return this; }),
    headersSent: true,
    writableEnded: false,
    destroyed: false,
    locals: {},
  } as unknown as Response;
  return { res, capture: { frames, ended } };
}

function makeRequest(body: Record<string, unknown>, url = "/"): Request {
  return {
    method: "POST",
    url,
    originalUrl: url,
    baseUrl: "",
    headers: { "x-org-id": "org-1" },
    query: {},
    params: {},
    body,
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    on: vi.fn(),
  } as unknown as Request;
}

function handle(router: unknown, req: Request, res: Response): void {
  (router as { handle: (r: Request, s: Response, n: (e?: unknown) => void) => void }).handle(req, res, () => {});
}

const localFolder = {
  type: "local-folder",
  id: "/Users/ann/code/app",
  title: "app",
  metadata: { path: "/Users/ann/code/app", branch: "feature/x" },
};

const runBody = { userId: "user-1", task: "do a thing", agentSlug: "assistant", conversationId: "chat-conv-1" };

describe("run/stream local harness", () => {
  beforeEach(() => {
    vi.resetModules();
    state.target = null;
    state.dispatchArgs = [];
    state.fetchBodies = [];
    state.stickyFolder = null;
    state.copies = [];
    state.history = [];
    state.copyResult = { success: true };
    state.messageUpdates = [];
    state.handoffs = [];
    state.handoffResult = { handedOff: false, reason: "no_active_run" };
    state.runStarts = [];
    state.order = [];
    state.principal = { kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" };
    state.conversations = [{ id: "chat-conv-1", ownerUserId: "user-1", orgId: "org-1" }];
    state.invocable = true;
    vi.stubGlobal("fetch", vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (typeof init?.body === "string") state.fetchBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify({ success: true, sessionId: "server-session" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
  });

  it("tells the chat's title which run ended, however it ended", async () => {
    const { persistRunStreamResult } = await import("./run-stream.js");
    const ended = { conversationId: "chat-conv-1", agentSlug: "assistant", userId: "user-1", orgId: "org-1", content: "hi", assistantMessageId: "assistant-1" };
    state.titled = [];
    await persistRunStreamResult({ ...ended, sessionId: "s1", status: "completed" });
    await persistRunStreamResult({ ...ended, sessionId: "s2", status: "cancelled" });
    expect(state.titled).toEqual([expect.objectContaining({ sessionId: "s1" }), expect.objectContaining({ sessionId: "s2" })]);
  });

  it("leaves the server path untouched when no harness target resolves", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.dispatchArgs).toHaveLength(0);
    expect(capture.frames.map((f) => f.event)).toContain("run");
    expect(capture.frames.find((f) => f.event === "run")?.data["sessionId"]).toBe("server-session");
  });

  it("takes a file with its bytes, and only its name, type and bytes", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const file = { fileName: "shot.png", mimeType: "image/png", data: "AAAA" };
    const named = { fileName: "b.png", mimeType: "image/png", gcsRef: "run-attachments/c2/b" };
    handle(runStreamRouter, makeRequest({ ...runBody, attachments: [{ ...file, gcsRef: "run-attachments/c2/a" }, named] }), makeResponse().res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));
    expect(state.fetchBodies[0]!["attachments"]).toEqual([file]);
  });

  it("sends on the same bytes it checked, however they were wrapped", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const data = " data:image/png;base64,AAAA";
    handle(runStreamRouter, makeRequest({ ...runBody, attachments: [{ fileName: "shot.png", mimeType: "image/png", data }] }), makeResponse().res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));
    expect(state.fetchBodies[0]!["attachments"]).toEqual([{ fileName: "shot.png", mimeType: "image/png", data: "AAAA" }]);
  });

  it("refuses a file type that uploads refuse, before anything runs", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest({ ...runBody, attachments: [{ fileName: "setup.exe", mimeType: "application/octet-stream", data: "AAAA" }] }), res);
    await capture.ended;
    expect(res.status).toHaveBeenCalledWith(400);
    expect(state.runStarts).toHaveLength(0);
  });

  describe("a browser's turn", () => {
    const signed = (body: Record<string, unknown>): Request => {
      const req = makeRequest(body);
      req.headers["x-claw-device-signature"] = "device.payload.signature";
      return req;
    };
    const { task: _task, ...sealedBody } = { ...runBody, sealedTask: { keyId: "k1", epk: "ZXBr", sealed: "Ym94" } };

    it("is asked to refresh when its question came as text, and nothing is stored or run", async () => {
      const { runStreamRouter } = await import("./run-stream.js");
      const { res, capture } = makeResponse();
      handle(runStreamRouter, signed(runBody), res);
      await capture.ended;

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({ success: false, error: expect.stringMatching(/^refresh-required: /) });
      expect(state.runStarts).toHaveLength(0);
      expect(state.fetchBodies).toHaveLength(0);
    });

    it("runs as text when it goes to a local harness", async () => {
      state.target = { provider: "codex-cli", device: { id: "device-1" } };
      const { runStreamRouter } = await import("./run-stream.js");
      handle(runStreamRouter, signed(runBody), makeResponse().res);
      await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));
    });

    it("starts a sealed turn with the command beside the box, and asks for the chat's title unless told not to", async () => {
      const { runFor } = await import("../lib/run-control.js");
      const { runStreamRouter } = await import("./run-stream.js");
      handle(runStreamRouter, signed({ ...sealedBody, command: "/compact" }), makeResponse().res);
      await vi.waitFor(() => expect(state.fetchBodies).toHaveLength(1));
      expect(state.fetchBodies[0]).toMatchObject({ task: "", compactBeforeRun: true });
      expect(vi.mocked(runFor).mock.lastCall?.[1]).toMatchObject({ browser: { signed: { sealedTask: sealedBody.sealedTask, command: "/compact" } }, makeTitle: true });
      handle(runStreamRouter, signed({ ...sealedBody, generateTitle: false }), makeResponse().res);
      await vi.waitFor(() => expect(state.fetchBodies).toHaveLength(2));
      expect(vi.mocked(runFor).mock.lastCall?.[1]).toMatchObject({ makeTitle: false });

      const { res } = makeResponse();
      handle(runStreamRouter, signed({ ...sealedBody, command: "/compact the salary report" }), res);
      await vi.waitFor(() => expect(res.status).toHaveBeenCalledWith(400));
      expect(state.fetchBodies).toHaveLength(2);
    });

    it("runs on the server when sealed, and fails when a local model was picked for it", async () => {
      const { runStreamRouter } = await import("./run-stream.js");
      handle(runStreamRouter, signed(sealedBody), makeResponse().res);
      await vi.waitFor(() => expect(state.fetchBodies).toHaveLength(1));

      state.target = { provider: "codex-cli", device: { id: "device-1" } };
      const { res, capture } = makeResponse();
      handle(runStreamRouter, signed({ ...sealedBody, providerOverride: { provider: "local-harness", model: "local-harness:codex-cli" } }), res);
      await capture.ended;
      expect(capture.frames.at(-1)).toMatchObject({ event: "done", data: { status: "failed", errorCode: "plain-task-required" } });
      expect(state.fetchBodies).toHaveLength(1);
      expect(state.dispatchArgs).toHaveLength(0);
    });
  });

  it("takes what another pod got for its stream, and nothing that pod did not send", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { sealEvent } = await import("../lib/channel-events.js");
    const channel = "sealed:run-stream:events";
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));
    const streamId = capture.frames.find((f) => f.event === "meta")!.data["streamId"];
    const progress = (toolLabel: string) => ({ kind: "progress", streamId, events: [{ event: "label", data: { toolLabel } }] });
    bus.hear("run-stream:events", JSON.stringify(progress("plain")));
    bus.hear(channel, JSON.stringify(progress("plain")));
    const real = sealEvent(channel, progress("Reading files"));
    bus.hear(channel, real);
    bus.hear(channel, real);
    bus.hear(channel, sealEvent(channel, { kind: "result", streamId, conversationId: "chat-conv-1", content: "The answer", status: "completed" }));
    await capture.ended;
    expect(capture.frames.filter((f) => f.event === "label").map((f) => f.data["toolLabel"])).toEqual(["Reading files"]);
    expect(capture.frames.at(-1)).toMatchObject({ event: "done", data: { status: "completed" } });
  });

  it("sends on what it got for a stream another pod holds", async () => {
    const { handleRunStreamProgress } = await import("./run-stream.js");
    const { eventReader } = await import("../lib/channel-events.js");
    bus.sent.length = 0;
    const out = await handleRunStreamProgress("harness-session", "stream-elsewhere", { textDelta: "Hello" });
    await out.after?.();
    expect(bus.sent.map(({ channel, raw }) => [channel, eventReader()(channel, raw)])).toEqual([
      ["sealed:run-stream:events", { kind: "progress", streamId: "stream-elsewhere", events: [{ event: "delta", data: { content: "Hello" } }] }],
    ]);
  });

  it("dispatches to the harness with the forward body as server fallback", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    const args = state.dispatchArgs[0]!;
    expect(state.fetchBodies).toHaveLength(0);
    expect(args["task"]).toBe("do a thing");
    expect(args["agentSlug"]).toBe("assistant");
    const fallback = args["serverFallbackBody"] as Record<string, unknown>;
    expect(fallback["task"]).toBe("do a thing");
    expect(fallback["callbackUrl"]).toBe(args["callbackUrl"]);
    expect(fallback["progressUrl"]).toBe(args["progressUrl"]);
    expect(String(args["callbackUrl"])).toContain("/internal/run-stream/");

    const runFrame = capture.frames.find((f) => f.event === "run");
    expect(runFrame?.data["sessionId"]).toBe("harness-session");
    expect(runFrame?.data["clawRunOrigin"]).toMatchObject({ kind: "local-harness", provider: "codex-cli" });
  });

  it("routes /design to the harness with a localSandbox envelope in local sandbox mode", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({ ...runBody, task: "/design make a landing page", sandboxMode: "local" }),
      res,
    );
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.fetchBodies).toHaveLength(0);
    const args = state.dispatchArgs[0]!;
    expect(args["task"]).toBe("/design make a landing page");
    expect(args["localSandbox"]).toMatchObject({ command: "/design", instruction: "sandbox instruction" });
    expect((args["localSandbox"] as { skills: unknown[] }).skills).toHaveLength(1);
  });

  it("marks the localSandbox envelope as container in container sandbox mode", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({ ...runBody, task: "/design make a landing page", sandboxMode: "container" }),
      res,
    );
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.fetchBodies).toHaveLength(0);
    const args = state.dispatchArgs[0]!;
    expect(args["localSandbox"]).toMatchObject({
      command: "/design",
      instruction: "sandbox instruction",
      container: true,
    });
  });

  it("keeps a /design task command on the server in remote sandbox mode", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({ ...runBody, task: "/design make a landing page", sandboxMode: "remote" }),
      res,
    );
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.dispatchArgs).toHaveLength(0);
    expect(state.fetchBodies[0]!["task"]).toBe("/design make a landing page");
  });

  it("keeps a /design task command on the server even with a harness pinned", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({
        ...runBody,
        task: "/design make a landing page",
        providerOverride: { provider: "local-harness", model: "local-harness:codex-cli" },
      }),
      res,
    );
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.dispatchArgs).toHaveLength(0);
    expect(state.fetchBodies[0]!["task"]).toBe("/design make a landing page");
  });

  it("skips the harness when the composer pins a litellm model", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest({ ...runBody, providerOverride: { provider: "litellm", model: "gpt-5" } }), res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.dispatchArgs).toHaveLength(0);
    expect(state.fetchBodies[0]!["providerOverride"]).toMatchObject({ provider: "litellm", model: "gpt-5" });
  });

  it("routes a local-harness pin to the desktop without forwarding it as a model override", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({ ...runBody, providerOverride: { provider: "local-harness", model: "local-harness:codex-cli" } }),
      res,
    );
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.fetchBodies).toHaveLength(0);
    const fallback = state.dispatchArgs[0]!["serverFallbackBody"] as Record<string, unknown>;
    expect(fallback["providerOverride"]).toBeUndefined();
    expect(state.dispatchArgs[0]!["target"]).toMatchObject({ provider: "codex-cli" });
  });

  it("falls back to the order-based resolver when the pinned harness provider is offline", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(
      runStreamRouter,
      makeRequest({ ...runBody, providerOverride: { provider: "local-harness", model: "local-harness:claude-code" } }),
      res,
    );
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.dispatchArgs[0]!["target"]).toMatchObject({ provider: "codex-cli" });
  });

  it("routes an attached local folder to the harness with a workspace envelope", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest({ ...runBody, attachedContext: [localFolder] }), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.fetchBodies).toHaveLength(0);
    const args = state.dispatchArgs[0]!;
    expect(args["workspace"]).toEqual({ path: "/Users/ann/code/app", name: "app", branch: "feature/x" });
    expect(args["noServerFallback"]).toBe(true);
    const fallback = args["serverFallbackBody"] as Record<string, unknown>;
    expect(fallback["attachedContext"]).toEqual([]);
  });

  it("fails the turn instead of falling back to the server when no device is online", async () => {
    state.target = null;
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest({ ...runBody, attachedContext: [localFolder] }), res);
    await vi.waitFor(() => expect(capture.frames.some((f) => f.event === "done")).toBe(true));

    expect(state.dispatchArgs).toHaveLength(0);
    expect(state.fetchBodies).toHaveLength(0);
    const done = capture.frames.find((f) => f.event === "done")!;
    expect(done.data["status"]).toBe("failed");
    expect(done.data["content"]).toBe(
      "This conversation is attached to a local folder, which needs the Xyne desktop app with a paired Codex or Claude CLI online.",
    );
    expect(state.messageUpdates.some((u) => u["status"] === "failed")).toBe(true);
  });

  it("reuses the folder attached on a previous turn", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    state.stickyFolder = localFolder;
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.fetchBodies).toHaveLength(0);
    expect(state.dispatchArgs[0]!["workspace"]).toEqual({
      path: "/Users/ann/code/app",
      name: "app",
      branch: "feature/x",
    });
  });

  it("hands the previous turn off before dispatching to the harness", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    state.handoffResult = { handedOff: true, reason: "local_harness_wrapped_up" };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.handoffs).toHaveLength(1);
    expect(state.handoffs[0]).toMatchObject({ conversationId: "chat-conv-1", agentSlug: "assistant", userId: "user-1" });
    const label = capture.frames.find((f) => f.event === "label");
    expect(label?.data["toolLabel"]).toBe("Wrapping up the previous reply first…");
  });

  /**
   * Wiring regression (prod 2026-09-28). The AgentRun row for THIS turn is
   * written at status "running" before dispatch, and the handoff runs after
   * that. If the handoff is not told which session is ours, its
   * newest-first "what is running on this conversation" lookup returns our own
   * row: claw-auth then interrupted a session xyne-claw had never started and
   * polled it for the full 30s timeout, on every chat turn.
   *
   * Types catch a missing `currentSessionId` at the call site; these catch the
   * things types cannot — the wrong id being threaded, or the row being written
   * after the handoff so the two drift apart.
   */
  it("tells the handoff which session is its own, and it is the row it just wrote", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.runStarts).toHaveLength(1);
    expect(state.handoffs).toHaveLength(1);

    const ownSessionId = state.runStarts[0]!["sessionId"];
    expect(typeof ownSessionId).toBe("string");
    expect(ownSessionId).toBeTruthy();

    // The row we wrote, the session we excluded, and the session we dispatched
    // must all be the same id. Any drift reopens the stall.
    expect(state.handoffs[0]!["currentSessionId"]).toBe(ownSessionId);
    expect(state.fetchBodies[0]!["sessionId"]).toBe(ownSessionId);
  });

  it("writes the run row before handing off, so the handoff must exclude it", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    // This ordering is deliberate (see lib/chat-run-record.ts) and is exactly
    // why the exclusion is mandatory. If someone reorders these, the exclusion
    // becomes dead code rather than a live guard — fix the test knowingly.
    expect(state.order).toEqual(["run-row-written", "handoff"]);
  });

  it("threads the same session id on the local-harness path too", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    expect(state.handoffs[0]!["currentSessionId"]).toBe(state.runStarts[0]!["sessionId"]);
  });

  it("skips the handoff entirely on a regenerate", async () => {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest({ ...runBody, isRegenerate: true }), res);
    await vi.waitFor(() => expect(state.fetchBodies.length).toBeGreaterThan(0));

    expect(state.handoffs).toHaveLength(0);
  });

  it("writes done and persists the message with clawRunOrigin when the harness result lands", async () => {
    state.target = { provider: "codex-cli", device: { id: "device-1" } };
    const { runStreamRouter, runStreamInternalRouter } = await import("./run-stream.js");
    const { chatMessageRepository } = await import("../repositories/index.js");
    const { res, capture } = makeResponse();
    handle(runStreamRouter, makeRequest(runBody), res);
    await vi.waitFor(() => expect(state.dispatchArgs).toHaveLength(1));

    const callbackUrl = new URL(String(state.dispatchArgs[0]!["callbackUrl"]));
    const streamId = callbackUrl.pathname.split("/").filter(Boolean).slice(-2)[0]!;

    const cbRes = makeResponse();
    const cbReq = makeRequest(
      {
        status: "completed",
        result: "answer from your laptop",
        sessionId: "harness-session",
        userId: "user-1",
        provider: "codex-cli",
        localHarness: { provider: "codex-cli", harnessName: "Codex CLI", label: "Ann's Codex CLI", ownerName: "Ann" },
      },
      `/${streamId}/callback`,
    );
    handle(runStreamInternalRouter, cbReq, cbRes.res);

    await vi.waitFor(() => expect(capture.frames.some((f) => f.event === "done")).toBe(true));

    const done = capture.frames.find((f) => f.event === "done")!;
    expect(done.data["content"]).toContain("answer from your laptop");
    expect(done.data["status"]).toBe("completed");
    expect(done.data["clawRunOrigin"]).toMatchObject({ kind: "local-harness", label: "Ann's Codex CLI" });
    expect(chatMessageRepository.update).toHaveBeenCalled();
  });
});

describe("run/stream answering again from an earlier message", () => {
  const at = (n: number) => new Date(2026, 0, 1, 0, n);
  const row = (id: string, role: string, parentId: string | null, n: number) => ({ id, role, parentId, createdAt: at(n), agentSlug: "assistant", content: "" });
  // u1 → a1, u1 → a2 (a regenerate), a2 → u2 → a3.
  const history = [row("u1", "user", null, 0), row("a1", "assistant", "u1", 1), row("a2", "assistant", "u1", 2), row("u2", "user", "a2", 3), row("a3", "assistant", "u2", 4)];
  const turn = { userId: "user-1", agentSlug: "assistant", conversationId: "chat-conv-1", sealedTask: { keyId: "k1", epk: "epk", sealed: "box" } };
  const again = { ...turn, isRegenerate: true, parentUserMessageId: "u1" };
  const edit = { ...turn, isEditUserMessage: true, editedUserMessageId: "u2", parentAssistantMessageId: "a2" };

  beforeEach(() => {
    vi.resetModules();
    Object.assign(state, { target: null, fetchBodies: [], runStarts: [], runsFailed: [], copies: [], copyResult: { success: true }, messageUpdates: [], history, invocable: true });
    state.principal = { kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" };
    state.conversations = [{ id: "chat-conv-1", ownerUserId: "user-1", orgId: "org-1" }];
  });

  afterEach(() => {
    state.history = [];
  });

  async function post(body: Record<string, unknown>) {
    const { runStreamRouter } = await import("./run-stream.js");
    const { res, capture } = makeResponse();
    const req = makeRequest(body);
    req.headers["x-claw-device-signature"] = "dev_1.cGF5bG9hZA.c2ln";
    handle(runStreamRouter, req, res);
    return { res, capture };
  }

  it.each([
    ["a first regenerate", { ...again, parentAssistantMessageId: "a1" }, "chat-conv-1"],
    ["a regenerate of a regenerate", { ...again, parentAssistantMessageId: "a2" }, "chat-conv-1__branch__a2"],
    ["an edit in a branch", edit, "chat-conv-1__branch__a2"],
  ])("%s copies the session with the turn's signature and runs in the new branch", async (_name, body, source) => {
    await post(body);
    await vi.waitFor(() => expect(state.fetchBodies).toHaveLength(1));
    expect(state.copies).toEqual([{
      agent: { id: "agent-id", orgId: "org-1", slug: "assistant" }, userId: "user-1", conversationId: "chat-conv-1",
      source, target: "chat-conv-1__branch__msg-1", deviceSignature: "dev_1.cGF5bG9hZA.c2ln",
    }]);
    expect(state.fetchBodies[0]).toMatchObject({ conversationId: "chat-conv-1", piSessionConversationId: "chat-conv-1__branch__msg-1" });
  });

  it("ends the turn as a run refused for want of approval when the copy is, and starts no run", async () => {
    state.copyResult = { success: false, error: "approval-required" };
    const { res, capture } = await post(again);
    await capture.ended;
    expect(capture.frames).toEqual([{ event: "error", data: { error: "Failed to start agent", errorCode: "approval-required" } }]);
    expect(res.status).not.toHaveBeenCalled();
    expect(state.fetchBodies).toEqual([]);
    expect(state.messageUpdates.at(-1)).toEqual({ content: "Failed to start agent", status: "failed" });
    expect(state.runsFailed).toEqual([{ sessionId: state.runStarts[0]!["sessionId"], error: "approval-required" }]);
  });

  it("answers any other failed copy with an error", async () => {
    state.copyResult = { success: false, error: "clone-session failed" };
    const { res, capture } = await post(again);
    await capture.ended;
    expect(res.status).toHaveBeenCalledWith(500);
    expect(state.fetchBodies).toEqual([]);
    expect(state.runsFailed).toEqual([{ sessionId: state.runStarts[0]!["sessionId"], error: "clone-session failed" }]);
  });
});

describe("run/stream access", () => {
  const bob = { kind: "user" as const, userId: "user-2", ids: ["user-2"], orgId: "org-1" };
  const carol = { kind: "user" as const, userId: "user-3", ids: ["user-3"], orgId: "org-2" };

  beforeEach(() => {
    vi.resetModules();
    state.target = null;
    state.stickyFolder = null;
    state.handoffResult = { handedOff: false, reason: "no_active_run" };
    state.fetchBodies = [];
    state.runStarts = [];
    state.principal = { kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" };
    // A's direct chat and A's Spaces thread (Spaces is unreachable here: "unknown").
    state.conversations = [
      { id: "chat-a", ownerUserId: "user-1", orgId: "org-1", kind: "direct" },
      { id: "cthreada00000000000000000", ownerUserId: "user-1", orgId: "org-1", kind: "thread" },
    ];
    state.invocable = true;
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, sessionId: "server-session" }), { status: 200 })));
  });

  async function post(body: Record<string, unknown>) {
    const { runStreamRouter } = await import("./run-stream.js");
    const { chatMessageRepository } = await import("../repositories/index.js");
    const { res } = makeResponse();
    handle(runStreamRouter, makeRequest(body), res);
    await vi.waitFor(() => expect((res.status as unknown as ReturnType<typeof vi.fn>).mock.calls.length + state.fetchBodies.length).toBeGreaterThan(0), { timeout: 5_000 });
    return { status: (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], created: chatMessageRepository.create as ReturnType<typeof vi.fn> };
  }

  it("runs in the person's own conversation", async () => {
    const out = await post({ userId: "user-1", task: "hi", conversationId: "chat-a" });
    expect(out.status).toBeUndefined();
    expect(state.fetchBodies.length).toBeGreaterThan(0);
  });

  it("takes only the turn's own settings from the body, and no provider configs", async () => {
    const turn = {
      webSearchEnabled: "true", deepResearchEnabled: "false", answerScope: "messages", answerContext: { sections: [] },
      SPACES_CONVERSATION_ID: "conv-9", SPACES_CANVAS_ID: "canvas-9", SPACES_CANVAS_VIEW_ACCESS_ID: "view-9",
    };
    await post({
      userId: "user-1", task: "hi", conversationId: "chat-a",
      agentConfig: { ...turn, toolPermissions: { "xyne-spaces__x": "allow" }, replyFormat: { type: "json" }, sbxGitRepos: ["r"], sdlcContext: {}, XYNE_AI_EXTENDED_URL: "http://x.example" },
      providerConfigs: { anthropic: { credential: { id: "cred-1" } } },
    });
    const [sent] = state.fetchBodies;
    const config = sent!["agentConfig"] as Record<string, unknown>;
    expect(config).toMatchObject(turn);
    for (const key of ["toolPermissions", "replyFormat", "sbxGitRepos", "sdlcContext", "XYNE_AI_EXTENDED_URL"]) expect(config).not.toHaveProperty(key);
    expect(sent).not.toHaveProperty("providerConfigs");
  });

  it("refuses another person's conversation, in the same org or another, and writes nothing", async () => {
    for (const [principal, conversationId] of [[bob, "chat-a"], [carol, "chat-a"], [bob, "cthreada00000000000000000"], [carol, "cthreada00000000000000000"]] as const) {
      state.principal = principal;
      const out = await post({ userId: principal.userId, task: "hi", conversationId });
      expect(out.status).toBe(404);
      expect(out.created).not.toHaveBeenCalled();
    }
    expect(state.fetchBodies).toHaveLength(0);
    expect(state.conversations.map((c) => c.ownerUserId)).toEqual(["user-1", "user-1"]);
  });

  it("refuses a body userId that isn't the signed-in person", async () => {
    state.principal = bob;
    const out = await post({ userId: "user-1", task: "hi" });
    expect(out.status).toBe(404);
    expect(out.created).not.toHaveBeenCalled();
  });

  it("refuses an agent the person may not invoke", async () => {
    state.invocable = false;
    const out = await post({ userId: "user-1", task: "hi", conversationId: "chat-a", agentSlug: "private" });
    expect(out.status).toBe(404);
    expect(out.created).not.toHaveBeenCalled();
  });

  it("claims a minted conversation for the person before writing to it", async () => {
    await post({ userId: "user-1", task: "hi" });
    expect(state.conversations.find((c) => c.id.startsWith("chat-") && c.id !== "chat-a")).toMatchObject({ ownerUserId: "user-1", orgId: "org-1" });
  });

  it("refuses late follow-ups into a stream bound to another run", async () => {
    const { runStreamInternalRouter } = await import("./run-stream.js");
    const { agentRunRepository } = await import("../repositories/index.js");
    const { res } = makeResponse();
    const now = new Date().toISOString();
    handle(runStreamInternalRouter, makeRequest(
      { sessionId: "someone-elses-session", suggestions: ["a", "b", "c"], startedAt: now, completedAt: now, enabledByV2Flag: true },
      "/stream-1/callback/follow-ups",
    ), res);
    await vi.waitFor(() => expect(res.status).toHaveBeenCalled());
    expect(res.status).toHaveBeenCalledWith(404);
    expect(agentRunRepository.appendToolInvocation).not.toHaveBeenCalled();
  });
});
