import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({
  /** false => the agent is not visible to this user. */
  agentVisible: true as boolean,
  target: null as null | { provider: string; device: { id: string } },
  dispatchArgs: [] as Array<Record<string, unknown>>,
  fetchBodies: [] as Array<Record<string, unknown>>,
  persisted: [] as Array<Record<string, unknown>>,
  stickyFolder: null as unknown,
  messageUpdates: [] as Array<Record<string, unknown>>,
  handoffs: [] as Array<Record<string, unknown>>,
  handoffResult: { handedOff: false, reason: "no_active_run" } as { handedOff: boolean; reason: string },
  /** Args every AgentRun.start received — i.e. the pre-dispatch run rows. */
  runStarts: [] as Array<Record<string, unknown>>,
  /** Ordered trace of the two events whose ORDER is the whole bug. */
  order: [] as string[],
  config: {
    internalUrl: "http://auth.local",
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
  createLogger: () => ({
    error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(),
  }),
  createTraceId: () => "trace-eq",
}));

vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: vi.fn((_req: Request, _res: Response, next: () => void) => next()),
  requireResultToken: vi.fn(() => (_req: Request, _res: Response, next: () => void) => next()),
  verifiedUser: vi.fn(() => ({ userId: "user-1", orgId: "org-1", via: "session" })),
}));

vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: vi.fn(() => "user-1"),
  getAgentEditAccess: vi.fn(async () => null),
  isClawAdmin: vi.fn(async () => false),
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
  },
}));

vi.mock("../repositories/index.js", () => ({
  // The route resolves its agent through the VISIBILITY-checked lookup now, and
  // the canonical run-start path reuses that same row, so this is the one place
  // the agent comes from. Returns the same shape the prisma mock below did.
  agentRepository: {
    findBySlugVisibleTo: vi.fn(async (slug: string) =>
      state.agentVisible === false
        ? null
        : {
            id: "agent-id",
            slug,
            orgId: "org-1",
            name: "Assistant",
            description: "",
            config: {
              providerOrder: ["codex-cli"],
              modelSettings: { model: "m-std", thinkingLevel: "low" },
              fastModeProfile: { providers: ["cerebras"], modelSettings: { model: "m-fast", thinkingLevel: "minimal" } },
            },
            systemPrompt: null,
            delegationTier: null,
          },
    ),
  },
  chatMessageRepository: {
    create: vi.fn(async (data: Record<string, unknown>) => {
      eq.msgSeq += 1;
      const row = { id: `msg-${eq.msgSeq}`, createdAt: new Date(), ...data };
      eq.created.push(row);
      return row;
    }),
    update: vi.fn(async (_id: string, data: Record<string, unknown>) => {
      state.messageUpdates.push(data);
      return { id: "assistant-1" };
    }),
    findByConversation: vi.fn(async () => eq.existing),
    findByConversationAndAgent: vi.fn(async (_c: string, slug: string) =>
      eq.existing.filter((m) => m["agentSlug"] === slug),
    ),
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
    findBySessionId: vi.fn(async () => null),
    appendToolInvocation: vi.fn(async () => ({})),
    updateProgress: vi.fn(async () => ({})),
  },
  chatAttachmentRepository: {
    linkToMessage: vi.fn(async () => ({})),
    findManyByIdsForUser: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        originalFilename: id === "att-design" ? "design.html" : `${id}.txt`,
        mimeType: id === "att-design" ? "text/html" : "text/plain",
        url: `gs://bucket/${id}`,
        size: 64,
      })),
    ),
  },
  userAgentConfigRepository: { findByUserAndAgent: vi.fn(async () => null) },
}));

vi.mock("../services/storageService.js", () => ({
  gcsService: { uploadFile: vi.fn(async () => undefined), getFileBuffer: vi.fn(async () => Buffer.from("file-bytes")) },
}));

vi.mock("../lib/agent-provider-config.js", () => ({
  resolveAgentProviderConfigs: vi.fn(async () => ({ provider: undefined, providerConfigs: {}, providerOrder: [] })),
  agentDefaultSpeed: vi.fn(() => "standard"),
  parseFastModeProfile: vi.fn(() => ({ providers: "" })),
}));

vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));

vi.mock("../lib/sdlc-repository-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveSdlcRepositoryForUser: vi.fn(async () => ({ ok: true, context: null })),
  resolveSdlcHubContextForUser: vi.fn(async () => null),
}));

vi.mock("../lib/artifact-app-session.js", () => ({ attachArtifactToSessionApp: vi.fn(async () => null) }));

vi.mock("../lib/live-conversation-bus.js", () => ({ publishLiveEvent: vi.fn() }));

vi.mock("../lib/live-delta-coalescer.js", () => ({ pushDelta: vi.fn(), endDeltaCoalescer: vi.fn() }));

vi.mock("../lib/consume-claw-stream.js", () => ({ consumeAlreadyOpenStream: vi.fn(async () => undefined) }));

// The server path starts the run in-process; record the body it would have sent.

vi.mock("./lib/branching.js", () => ({
  branchPiConversationId: vi.fn((conv: string, msgId: string) => `${conv}::branch::${msgId}`),
  piSessionStoreKey: vi.fn((pi: string, slug: string) => `${pi}#${slug}`),
  resolvePiConversationIdForPath: vi.fn(() => "conv-1"),
  cloneBranchSession: vi.fn(async (args: Record<string, unknown>) => {
    eq.cloneCalls.push(args);
    return { success: true };
  }),
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      publish: vi.fn(async () => 1),
      subscribe: vi.fn(async () => 1),
      on: vi.fn(),
      get: vi.fn(async () => null),
      set: vi.fn(async () => "OK"),
      del: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
      duplicate: () => ({ subscribe: vi.fn(async () => 1), on: vi.fn() }),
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
  // Server-path parity suite: the transport decision itself is pinned by the
  // runs-v2 route tests; here every turn stays on the server, context unsplit.
  planLocalHarnessRun: vi.fn(async (input: { attachedContext: unknown }) => ({
    kind: "server",
    forwardedAttachedContext: input.attachedContext,
  })),
  localHarnessProviderLabel: vi.fn((p: string) => p),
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
}));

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

const runBody = { userId: "user-1", task: "do a thing", agentSlug: "assistant", conversationId: "conv-1" };


// ── Equivalence additions ────────────────────────────────────────────────────
const eq = vi.hoisted(() => ({
  startRunBodies: [] as Array<Record<string, unknown>>,
  startRunInputs: [] as Array<Record<string, unknown>>,
  legacyBodies: [] as Array<Record<string, unknown>>,
  /** Seeded conversation rows BOTH doors read (findByConversation). */
  existing: [] as Array<Record<string, unknown>>,
  /** Every ChatMessage row created during a drive. */
  created: [] as Array<Record<string, unknown>>,
  cloneCalls: [] as Array<Record<string, unknown>>,
  msgSeq: 0,
}));

vi.mock("../lib/run-control.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  runFor: vi.fn(async (body: Record<string, unknown>) => {
    eq.legacyBodies.push(body);
    return { ok: true, sessionId: String(body["sessionId"] ?? "sess-legacy") };
  }),
}));

vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    eq.startRunInputs.push(input);
    eq.startRunBodies.push(input["body"] as Record<string, unknown>);
    return { ok: true, sessionId: String((input["body"] as Record<string, unknown>)["sessionId"] ?? "sess-eq") };
  }),
}));

const { runsV2Router } = await import("./runs-v2.js");

function capturingRes() {
  const statuses: number[] = [];
  const payloads: unknown[] = [];
  const writes: string[] = [];
  const res = {
    status: vi.fn(function st(this: Response, c: number) { statuses.push(c); return this; }),
    json: vi.fn(function js(this: Response, b: unknown) { payloads.push(b); return this; }),
    writeHead: vi.fn(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((c: string) => { writes.push(String(c).slice(0, 200)); return true; }),
    end: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    locals: {},
  } as unknown as Response;
  return { res, statuses, payloads, writes };
}

async function driveLegacy(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  eq.legacyBodies.length = 0;
  eq.created.length = 0;
  eq.cloneCalls.length = 0;
  const { runStreamRouter } = await import("./run-stream.js");
  const cap = capturingRes();
  handle(runStreamRouter, makeRequest(body), cap.res);
  const started = Date.now();
  while (eq.legacyBodies.length === 0 && Date.now() - started < 8000) await new Promise((r) => setTimeout(r, 20));
  if (!eq.legacyBodies[0]) {
    throw new Error(
      `legacy route never dispatched: statuses=${JSON.stringify(cap.statuses)} payloads=${JSON.stringify(cap.payloads).slice(0, 300)} writes=${JSON.stringify(cap.writes.slice(0, 3))}`,
    );
  }
  // runFor adds the identity itself; normalise it away so the layers compare.
  const { userId: _legacyUser, ...legacy } = eq.legacyBodies[0];
  void _legacyUser;
  return legacy;
}

async function driveV2(raw: Record<string, unknown>): Promise<{ body: Record<string, unknown>; input: Record<string, unknown> }> {
  // Exactly the transformation a FLIPPED client performs: identity leaves the
  // body (it travels as the credential) — nothing else changes.
  const { userId: _dropped, ...body } = raw;
  void _dropped;
  eq.startRunBodies.length = 0;
  eq.startRunInputs.length = 0;
  eq.created.length = 0;
  eq.cloneCalls.length = 0;
  const req = {
    method: "POST",
    url: "/",
    originalUrl: "/claw/api/v2/runs",
    baseUrl: "",
    headers: { "x-user-id": "user-1", "x-org-id": "org-1" },
    query: {},
    params: {},
    body,
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    on: vi.fn(),
  } as unknown as Request;
  const cap = capturingRes();
  handle(runsV2Router, req, cap.res);
  const started = Date.now();
  while (eq.startRunBodies.length === 0 && Date.now() - started < 8000) await new Promise((r) => setTimeout(r, 20));
  if (!eq.startRunBodies[0]) {
    throw new Error(
      `v2 route never dispatched: statuses=${JSON.stringify(cap.statuses)} payloads=${JSON.stringify(cap.payloads).slice(0, 300)}`,
    );
  }
  return { body: eq.startRunBodies[0], input: eq.startRunInputs[0]! };
}

/**
 * The dual-route equivalence suite: the SAME rich-chat request, driven through
 * the legacy /run/stream route and through POST /claw/api/v2/runs, captured at
 * the SAME layer (startRun's input body). The diff between the two dispatch
 * bodies IS the migration's remaining surface — every divergence must be in
 * one of the two documented sets below, or this suite fails and the port is
 * provably incomplete.
 */
const RICH_CHAT = {
  userId: "user-1",
  task: "do a thing",
  agentSlug: "assistant",
  conversationId: "conv-1",
  channelId: "chan-1",
  canvasIds: ["cv-1"],
  ticketIds: ["tk-1"],
  callIds: ["cl-1"],
  attachedContext: [{ type: "message", id: "m-1" }],
  researchContext: { topic: "x" },
  webSearchEnabled: true,
  deepResearchEnabled: false,
  generateFollowUpSuggestions: true,
  subagentProviders: { helper: "claude" },
};

/** Fields the v2 dispatch DEFERS to the run layer (resolved server-side there),
 *  or replaces with its own server-built values. Each entry is a decision, not
 *  a gap: provider* moves to subject-scoped resolution (resolveProvidersForUserId),
 *  the callback pair is the conversation-scoped internal one, and contextFiles
 *  is REJECTED on v2 (the ungated-contextFiles security finding). agentConfig
 *  is NOT in this set: both doors now build it identically (modelSettings,
 *  fastModeProfile, followUp history/agent context, sdlcContext, widened card
 *  tools) — CLIENT-supplied agentConfig stays refused by name at the boundary. */
const V2_DEFERRED_OR_REPLACED = new Set([
  "provider",
  "providerConfigs",
  "providerOrder",
  "contextFiles",
  "callbackUrl",
  "progressUrl",
  "sessionId",
  "userId",
  "orgId",
  "subagentProviderMode",
]);

describe("dual-route equivalence: one request, two doors, one dispatch", () => {
  it("every field the legacy dispatch carries is either equal on v2 or documented", async () => {
    const legacy = await driveLegacy({ ...RICH_CHAT });
    const v2 = (await driveV2({ ...RICH_CHAT })).body;

    const unexplained: string[] = [];
    for (const key of Object.keys(legacy)) {
      if (V2_DEFERRED_OR_REPLACED.has(key)) continue;
      const a = JSON.stringify(legacy[key]);
      const b = JSON.stringify(v2[key]);
      if (a !== b) unexplained.push(`${key}: legacy=${String(a).slice(0, 80)} v2=${String(b).slice(0, 80)}`);
    }
    expect(unexplained).toEqual([]);
  });

  it("v2 adds nothing the legacy dispatch did not carry, beyond its own callback pair", async () => {
    const legacy = await driveLegacy({ ...RICH_CHAT });
    const v2 = (await driveV2({ ...RICH_CHAT })).body;
    const extras = Object.keys(v2).filter((k) => !(k in legacy) && !V2_DEFERRED_OR_REPLACED.has(k));
    expect(extras.sort()).toEqual(["traceId"].filter((k) => k in v2).sort());
  });

  it("the passthrough fields arrive verbatim on v2", async () => {
    const v2 = (await driveV2({ ...RICH_CHAT })).body;
    expect(v2["channelId"]).toBe("chan-1");
    expect(v2["canvasIds"]).toEqual(["cv-1"]);
    expect(v2["ticketIds"]).toEqual(["tk-1"]);
    expect(v2["callIds"]).toEqual(["cl-1"]);
    expect(v2["attachedContext"]).toEqual([{ type: "message", id: "m-1" }]);
    expect(v2["researchContext"]).toEqual({ topic: "x" });
    expect(v2["webSearchEnabled"]).toBe(true);
    expect(v2["deepResearchEnabled"]).toBe(false);
    expect(v2["generateFollowUpSuggestions"]).toBe(true);
    expect(v2["subagentProviders"]).toEqual({ helper: "claude" });
  });

  it("v2 resolves the PERSONAL provider ladder, as the legacy route did inline", async () => {
    const { input } = await driveV2({ ...RICH_CHAT });
    // The legacy route resolved personal->agent itself and inlined the configs;
    // v2 defers to the run layer's subject-scoped ladder — the same resolver —
    // keyed by the verified user.
    expect(input["resolveProvidersForUserId"]).toBe("user-1");
  });

  it.each(["instant"]) (
    "refuses the unported transform field %s BY NAME, never silently dropping it",
    async (field) => {
      const req = {
        method: "POST",
        url: "/",
        originalUrl: "/claw/api/v2/runs",
        baseUrl: "",
        headers: {},
        query: {},
        params: {},
        body: (() => { const { userId: _u, ...rest } = RICH_CHAT as Record<string, unknown>; void _u; return { ...rest, [field]: field === "isRegenerate" ? true : "x" }; })(),
        ip: "127.0.0.1",
        socket: { remoteAddress: "127.0.0.1" },
        on: vi.fn(),
      } as unknown as Request;
      const statuses: number[] = [];
      const payloads: unknown[] = [];
      const res = {
        status: vi.fn(function s(this: Response, c: number) { statuses.push(c); return this; }),
        json: vi.fn(function j(this: Response, b: unknown) { payloads.push(b); return this; }),
        writeHead: vi.fn(), write: vi.fn(), end: vi.fn(), on: vi.fn(),
        headersSent: false, writableEnded: false, destroyed: false, locals: {},
      } as unknown as Response;
      handle(runsV2Router, req, res);
      const started = Date.now();
      while (statuses.length === 0 && Date.now() - started < 2000) await new Promise((r) => setTimeout(r, 15));
      expect(statuses).toContain(400);
      expect(JSON.stringify(payloads)).toContain(field);
    },
  );

  it("speed=fast + thinkingLevel: both doors build the SAME modelSettings and fast profile", async () => {
    const legacy = await driveLegacy({ ...RICH_CHAT, speed: "fast", thinkingLevel: "high" });
    const v2r = await driveV2({ ...RICH_CHAT, speed: "fast", thinkingLevel: "high" });
    const lc = legacy["agentConfig"] as Record<string, unknown>;
    const vc = v2r.body["agentConfig"] as Record<string, unknown>;
    // Fast runs carry the agent's stored modelSettings + the overrides; the
    // per-message thinking choice must also override the fast profile's own.
    expect(vc["modelSettings"]).toEqual({ model: "m-std", thinkingLevel: "high", speed: "fast" });
    expect(vc["modelSettings"]).toEqual(lc["modelSettings"]);
    expect(vc["fastModeProfile"]).toEqual({ providers: ["cerebras"], modelSettings: { model: "m-fast", thinkingLevel: "high" } });
    expect(vc["fastModeProfile"]).toEqual(lc["fastModeProfile"]);
    // The subject ladder resolves with this speed: legacy resolved inline
    // (run-stream.ts:794-805); v2 threads it to the SAME resolver in the run
    // layer instead of resolving at the route.
    expect(v2r.input["resolveProvidersSpeed"]).toBe("fast");
  });

  it("thinkingLevel on a standard run: ONLY that field, no stored settings, on both doors", async () => {
    const legacy = await driveLegacy({ ...RICH_CHAT, thinkingLevel: "medium" });
    const v2 = (await driveV2({ ...RICH_CHAT, thinkingLevel: "medium" })).body;
    expect((v2["agentConfig"] as Record<string, unknown>)["modelSettings"]).toEqual({ thinkingLevel: "medium" });
    expect((legacy["agentConfig"] as Record<string, unknown>)["modelSettings"]).toEqual({ thinkingLevel: "medium" });
    expect((v2["agentConfig"] as Record<string, unknown>)["fastModeProfile"]).toBeUndefined();
    expect((legacy["agentConfig"] as Record<string, unknown>)["fastModeProfile"]).toBeUndefined();
  });

  it("the AI-screen presentation primer and widened card tools ride BOTH doors", async () => {
    const legacy = await driveLegacy({ ...RICH_CHAT });
    const v2 = (await driveV2({ ...RICH_CHAT })).body;
    expect(String(v2["additionalInstructions"])).toMatch(/^## Artifact cards in this chat/);
    expect(v2["additionalInstructions"]).toBe(legacy["additionalInstructions"]);
    const tools = (c: unknown) => ((c as Record<string, unknown>)["tools"] as Record<string, unknown>)?.["custom"];
    expect(tools(v2["agentConfig"])).toEqual(tools(legacy["agentConfig"]));
    expect(tools(v2["agentConfig"])).toEqual(expect.arrayContaining(["ask-user-question", "post-code-block", "post-diff", "post-chart"]));
  });

  it.each([
    ["speed", "fasst", "speed must be"],
    ["thinkingLevel", "ultra", "thinkingLevel must be one of"],
    ["studioMode", "paint", "Unknown studioMode"],
    ["designArtifactAttachmentId", "att-design", "Invalid Design Studio artifact"],
    // The claw runtime Zod-validates these (XYNE-67435): the door refuses them
    // first, so a bad value cannot fail LATE with rows already written.
    ["mode", "design", "mode must be"],
    ["idempotencyKey", "no:colons:allowed", "idempotencyKey must be 1-128 characters"],
  ])("refuses an invalid %s value where legacy silently ignored it", async (field, value, message) => {
    const { userId: _u, ...rest } = RICH_CHAT as Record<string, unknown>;
    void _u;
    const req = {
      method: "POST", url: "/", originalUrl: "/claw/api/v2/runs", baseUrl: "",
      headers: { "x-user-id": "user-1", "x-org-id": "org-1" }, query: {}, params: {},
      body: { ...rest, [field]: value },
      ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, on: vi.fn(),
    } as unknown as Request;
    const cap = capturingRes();
    handle(runsV2Router, req, cap.res);
    const started = Date.now();
    while (cap.statuses.length === 0 && Date.now() - started < 2000) await new Promise((r) => setTimeout(r, 15));
    expect(cap.statuses).toContain(400);
    expect(JSON.stringify(cap.payloads)).toContain(message);
  });

  /** A design-studio turn: the preview inspector's selection, a page selection
   *  from the workspace browser, and the open-tabs context — the Tier-2 fields
   *  now TRANSFORMED on the canonical path via lib/ai-screen-request.ts. */
  const DESIGN_CHAT = {
    ...RICH_CHAT,
    studioMode: "design",
    designSelection: {
      scope: "element",
      selector: "main > section.hero",
      tagName: "section",
      label: "Hero",
      classes: ["hero", "dark"],
      text: "Welcome",
      styles: { color: "rgb(0, 0, 0)" },
    },
    pageSelection: { text: "the selected passage", url: "https://docs.example/p", title: "Spec", intent: "edit" },
    openItems: {
      container: "Roadmap",
      items: [{ title: "Q3 plan", kind: "CANVAS", url: "https://x/p1", active: true }],
      placement: { channelId: "chan-9", folderId: "fold-3" },
    },
  };

  it("design-studio turn: both doors produce the SAME task and instruction blocks", async () => {
    const legacy = await driveLegacy({ ...DESIGN_CHAT });
    const v2 = (await driveV2({ ...DESIGN_CHAT })).body;

    // The design-mode task transform, identically on both doors.
    expect(legacy["task"]).toBe("/design do a thing");
    expect(v2["task"]).toBe(legacy["task"]);

    // One implementation, not two that happen to agree: with no /ai-screen
    // command in the task, the legacy enrichment contributes nothing, so the
    // assembled additionalInstructions must be byte-identical.
    expect(typeof v2["additionalInstructions"]).toBe("string");
    expect(v2["additionalInstructions"]).toBe(legacy["additionalInstructions"]);
    for (const marker of [
      "## Design Studio selection (captured by the preview inspector)",
      "- Stable selector: main > section.hero",
      "## Page selection (captured from the workspace browser)",
      "The user picked this passage to change.",
      "## Open on the user's screen",
      '- [open now] Q3 plan (canvas) — https://x/p1',
      'channelId="chan-9", trackFolderId="fold-3"',
    ]) {
      expect(v2["additionalInstructions"]).toContain(marker);
    }

    // The raw inspector payloads are consumed by the transform, never forwarded.
    for (const raw of ["designSelection", "pageSelection", "openItems", "studioMode"]) {
      expect(v2[raw]).toBeUndefined();
    }
  });

  it("design fields on a NON-design turn: selection ignored, context blocks still apply", async () => {
    // studioMode gates only the design selection and the task prefix; page
    // selection and open items are plain-chat context too (legacy :643-:755).
    const { studioMode: _m, ...noMode } = DESIGN_CHAT as Record<string, unknown>;
    void _m;
    const legacy = await driveLegacy({ ...noMode });
    const v2 = (await driveV2({ ...noMode })).body;
    expect(v2["task"]).toBe("do a thing");
    expect(v2["task"]).toBe(legacy["task"]);
    expect(v2["additionalInstructions"]).toBe(legacy["additionalInstructions"]);
    expect(v2["additionalInstructions"]).not.toContain("## Design Studio selection");
    expect(v2["additionalInstructions"]).toContain("## Page selection");
    expect(v2["additionalInstructions"]).toContain("## Open on the user's screen");
  });

  it("the FLIPPED Spaces-backend payload: named v2 fields rebuild the agentConfig the legacy client inlined", async () => {
    // Left door: the clawAgentService payload as it stands today — a client-built
    // agentConfig (clawAgentService.ts:731-744) plus composed instruction text.
    const legacy = await driveLegacy({
      ...RICH_CHAT,
      additionalInstructions: "Approved action: deploy service X",
      agentConfig: {
        webSearchEnabled: "true",
        deepResearchEnabled: "false",
        answerScope: "mail",
        answerContext: { sections: [{ tab: "mail", items: [] }] },
        XYNE_AI_EXTENDED_URL: "https://ai.example/extended",
        SPACES_CONVERSATION_ID: "sconv-1",
        SPACES_CANVAS_ID: "cv-9",
        SPACES_DATA_SOURCE_ID: "ds-1",
        SPACES_DASHBOARD_DRAFT_ID: "draft-1",
        SPACES_FOCUSED_COMPONENT_ID: "fc-1",
      },
    });

    // Right door: the SAME request as the flipped client sends it — named
    // fields, no client agentConfig, identity in the (delegated) credential.
    const { verifiedUser } = await import("../middleware/require-auth.js");
    vi.mocked(verifiedUser).mockReturnValue({ userId: "user-1", orgId: "org-1", via: "delegation" });
    try {
      const v2 = (await driveV2({
        ...RICH_CHAT,
        additionalInstructions: "Approved action: deploy service X",
        answerScope: "mail",
        answerContext: { sections: [{ tab: "mail", items: [] }] },
        extendedAiUrl: "https://ai.example/extended",
        spacesConversationId: "sconv-1",
        canvasId: "cv-9",
        dataSourceId: "ds-1",
        draftId: "draft-1",
        focusedComponentId: "fc-1",
      })).body;

      const lc = legacy["agentConfig"] as Record<string, unknown>;
      const vc = v2["agentConfig"] as Record<string, unknown>;
      for (const key of [
        "answerScope",
        "answerContext",
        "XYNE_AI_EXTENDED_URL",
        "SPACES_CONVERSATION_ID",
        "SPACES_CANVAS_ID",
        "SPACES_DATA_SOURCE_ID",
        "SPACES_DASHBOARD_DRAFT_ID",
        "SPACES_FOCUSED_COMPONENT_ID",
      ]) {
        expect(vc[key], key).toEqual(lc[key]);
      }
      // The ONE intentional drop, by name: the stringified webSearchEnabled /
      // deepResearchEnabled agentConfig echoes have NO reader anywhere in claw —
      // the run layer reads the top-level booleans, which both doors carry.
      expect(vc["webSearchEnabled"]).toBeUndefined();
      expect(vc["deepResearchEnabled"]).toBeUndefined();
      expect(v2["webSearchEnabled"]).toBe(legacy["webSearchEnabled"]);

      // Client text leads, then the primer, then nothing else on this fixture —
      // byte-identical across the doors.
      expect(v2["additionalInstructions"]).toBe(legacy["additionalInstructions"]);
      expect(String(v2["additionalInstructions"])).toMatch(/^Approved action: deploy service X\n\n## Artifact cards/);
    } finally {
      vi.mocked(verifiedUser).mockReturnValue({ userId: "user-1", orgId: "org-1", via: "session" });
    }
  });

  it.each(["extendedAiUrl", "additionalInstructions"])(
    "%s is refused BY NAME for a non-delegated caller",
    async (field) => {
      const { userId: _u, ...rest } = RICH_CHAT as Record<string, unknown>;
      void _u;
      const req = {
        method: "POST", url: "/", originalUrl: "/claw/api/v2/runs", baseUrl: "",
        headers: { "x-user-id": "user-1", "x-org-id": "org-1" }, query: {}, params: {},
        body: { ...rest, [field]: field === "extendedAiUrl" ? "https://x.example" : "text" },
        ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, on: vi.fn(),
      } as unknown as Request;
      const cap = capturingRes();
      handle(runsV2Router, req, cap.res);
      const started = Date.now();
      while (cap.statuses.length === 0 && Date.now() - started < 2000) await new Promise((r) => setTimeout(r, 15));
      expect(cap.statuses).toContain(403);
      expect(JSON.stringify(cap.payloads)).toContain(field);
    },
  );

  it("inline attachments (the legacy shape) ride v2 and hydrate into the SAME dispatch", async () => {
    const withFile = { attachments: [{ fileName: "notes.txt", mimeType: "text/plain", data: "aGVsbG8=" }] };
    const legacy = await driveLegacy({ ...RICH_CHAT, ...withFile });
    const v2 = (await driveV2({ ...RICH_CHAT, ...withFile })).body;
    expect(v2["attachments"]).toEqual([{ fileName: "notes.txt", mimeType: "text/plain", data: "aGVsbG8=" }]);
    expect(v2["attachments"]).toEqual(legacy["attachments"]);
  });

  it("the ids the canonical door mints satisfy the claw runtime's safe-id charset", async () => {
    // XYNE-67435 made the runtime's sessionId/conversationId/agentSlug strict
    // ([A-Za-z0-9_-]{1,128}, apps/xyne-claw/src/safe-id.ts). The canonical door
    // mints a UUID runId and chat-<uuid> conversations — this pins that they
    // stay inside that charset, so the two validators cannot drift apart.
    const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
    const v2 = (await driveV2({ ...RICH_CHAT, conversationId: undefined })).body;
    expect(String(v2["sessionId"])).toMatch(SAFE_ID_RE);
    expect(String(v2["conversationId"])).toMatch(SAFE_ID_RE);
    expect(String(v2["agentSlug"])).toMatch(SAFE_ID_RE);
  });

  it("the Design Studio artifact is hydrated identically on both doors", async () => {
    // Legacy hydrated inline (:1241-1269): ownership-checked row, html-only,
    // bytes from GCS, mimeType FORCED to text/html. v2 hydrates in the
    // canonical path. Same row, same bytes, same dispatch shape.
    const body = { ...DESIGN_CHAT, designArtifactAttachmentId: "att-design" };
    const legacy = await driveLegacy({ ...body });
    const v2 = (await driveV2({ ...body })).body;
    expect(v2["attachments"]).toEqual([
      { fileName: "design.html", mimeType: "text/html", data: Buffer.from("file-bytes").toString("base64") },
    ]);
    expect(v2["attachments"]).toEqual(legacy["attachments"]);
  });

  /** A seeded two-row conversation: one user turn and its answer. */
  function seedConversation() {
    eq.existing = [
      { id: "u1", role: "user", parentId: null, agentSlug: "assistant", createdAt: new Date(1), content: "hi" },
      { id: "a1", role: "assistant", parentId: "u1", agentSlug: "assistant", createdAt: new Date(2), content: "hello" },
    ];
  }

  it("regenerate: NO new user row, branched PI session, isRegenerate rides — on both doors", async () => {
    seedConversation();
    try {
      const REGEN = { ...RICH_CHAT, isRegenerate: true, parentUserMessageId: "u1", parentAssistantMessageId: "a1" };

      const legacy = await driveLegacy({ ...REGEN });
      const legacyCreated = [...eq.created];
      const legacyClones = [...eq.cloneCalls];

      const v2 = (await driveV2({ ...REGEN })).body;
      const v2Created = [...eq.created];
      const v2Clones = [...eq.cloneCalls];

      for (const [door, created] of [["legacy", legacyCreated], ["v2", v2Created]] as const) {
        const users = created.filter((m) => m["role"] === "user");
        const assistants = created.filter((m) => m["role"] === "assistant");
        expect(users, `${door} must not duplicate the user turn`).toHaveLength(0);
        expect(assistants).toHaveLength(1);
        expect(assistants[0]!["parentId"]).toBe("u1");
      }

      expect(legacy["isRegenerate"]).toBe(true);
      expect(v2["isRegenerate"]).toBe(true);
      // Each door branches the PI session off ITS OWN placeholder id; the shape
      // and the clone source are what must agree.
      expect(String(legacy["piSessionConversationId"])).toMatch(/^conv-1::branch::msg-\d+$/);
      expect(String(v2["piSessionConversationId"])).toMatch(/^conv-1::branch::msg-\d+$/);
      expect(legacyClones).toHaveLength(1);
      expect(v2Clones).toHaveLength(1);
      expect(v2Clones[0]).toMatchObject({ sourceConversationId: "conv-1#assistant", branchMode: "beforeLastUser" });
      expect(legacyClones[0]).toMatchObject({ sourceConversationId: "conv-1#assistant", branchMode: "beforeLastUser" });
    } finally {
      eq.existing = [];
    }
  });

  it("edit-user: a SIBLING user row under the same parent, cloned before the edit — on both doors", async () => {
    seedConversation();
    try {
      const EDIT = { ...RICH_CHAT, task: "edited question", isEditUserMessage: true, editedUserMessageId: "u1" };

      await driveLegacy({ ...EDIT });
      const legacyCreated = [...eq.created];
      const legacyClones = [...eq.cloneCalls];

      const v2 = (await driveV2({ ...EDIT })).body;
      const v2Created = [...eq.created];
      const v2Clones = [...eq.cloneCalls];

      for (const [door, created] of [["legacy", legacyCreated], ["v2", v2Created]] as const) {
        const user = created.find((m) => m["role"] === "user");
        const assistant = created.find((m) => m["role"] === "assistant");
        expect(user, `${door} creates the edited sibling`).toBeDefined();
        // u1 is a root message, so its edit-sibling is a root message too.
        expect(user!["parentId"]).toBeNull();
        expect(user!["content"]).toBe("edited question");
        expect(assistant!["parentId"]).toBe(user!["id"]);
      }
      expect(v2["isRegenerate"]).toBeUndefined();
      expect(v2Clones).toHaveLength(1);
      expect(legacyClones).toHaveLength(1);
      expect(v2Clones[0]).toMatchObject({ branchMode: "beforeLastUser" });
    } finally {
      eq.existing = [];
    }
  });

  it("an invalid edit branch is refused BY NAME with no half-written turn", async () => {
    seedConversation();
    try {
      const { userId: _u, ...rest } = RICH_CHAT as Record<string, unknown>;
      void _u;
      const req = {
        method: "POST", url: "/", originalUrl: "/claw/api/v2/runs", baseUrl: "",
        headers: { "x-user-id": "user-1", "x-org-id": "org-1" }, query: {}, params: {},
        body: { ...rest, isEditUserMessage: true, editedUserMessageId: "u1", parentAssistantMessageId: "a1" },
        ip: "127.0.0.1", socket: { remoteAddress: "127.0.0.1" }, on: vi.fn(),
      } as unknown as Request;
      eq.created.length = 0;
      const cap = capturingRes();
      handle(runsV2Router, req, cap.res);
      const started = Date.now();
      while (cap.statuses.length === 0 && Date.now() - started < 2000) await new Promise((r) => setTimeout(r, 15));
      expect(cap.statuses).toContain(400);
      expect(JSON.stringify(cap.payloads)).toContain("Invalid edited user branch");
      expect(eq.created.filter((m) => m["role"] === "user")).toHaveLength(0);
    } finally {
      eq.existing = [];
    }
  });
});
