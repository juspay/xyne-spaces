import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * A route harness for the goal refire — the turn-N dispatch that the relooper
 * fires from POST /webhook/result when a goal is not yet met.
 *
 * It boots the REAL webhookRouter and drives the REAL /result handler. The
 * relooper's decision is stubbed (it is a judge, not a trust boundary), but
 * everything that matters here executes: the owner/actor equality guard, the
 * real actorFromResultCallback sealing a real actor from the AgentRun row, and
 * the dispatch itself.
 *
 * This harness deliberately pins TODAY's behaviour, including two things that
 * are about to change:
 *
 *   - the refire dispatches through runFor, not the shared boundary
 *   - the stored runPayload's providerConfigs are REPLAYED verbatim, which is
 *     how decrypted credentials reach a turn-N run
 *
 * Pinning them now means the Stage 2 migration shows up as a visible diff in
 * these expectations rather than as silence.
 */

const probes = vi.hoisted(() => ({
  runFor: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  startRun: [] as Array<Record<string, unknown>>,
  posted: [] as Array<Record<string, unknown>>,
  /** Which user the refire resolved providers FOR. */
  resolvedFor: [] as string[],
  /** Goals terminated by the refire. */
  terminated: [] as Array<{ conversationId: string; reason: string }>,
}));

const state = vi.hoisted(() => ({
  /** What the relooper decides for the finishing turn. */
  decision: null as null | Record<string, unknown>,
  /** The AgentRun row the real actor resolver reads. */
  run: null as null | Record<string, unknown>,
  /** The session context the /result handler resolves for this session. */
  ctx: null as null | Record<string, unknown>,
  /** Providers the owner can still resolve. */
  availableProviders: ["claude", "openai"] as string[],
  /** Per-call answers, for the pre-flight-vs-runtime window. */
  providerSeq: null as string[][] | null,
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.invalid",
    xyneClawUrl: "http://claw.local",
    spacesAppUrl: "https://spaces.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    xyneClawS2sKey: "k",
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

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () => ({ id: "agent-1", slug: "helper", name: "Helper", orgId: "org-1", spacesAppId: null, isDefault: false, config: null })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
  },
}));

// agentRunRepository.findBySessionId feeds the REAL actorFromResultCallback, so
// the actor under test is genuinely sealed rather than a fixture.
vi.mock("../repositories/index.js", () => {
  // Any repository method the dispatch tail touches resolves to null; only
  // findBySessionId is meaningful, because it feeds the real actor resolver.
  const stub = (overrides: Record<string, unknown> = {}) =>
    new Proxy(overrides, {
      get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => null)),
      has: () => true,
    });
  const explicit: Record<string, unknown> = {
    agentRunRepository: stub({ findBySessionId: vi.fn(async () => state.run) }),
    activeGoalRepository: stub({
      terminate: vi.fn(async (conversationId: string, _status: string, reason: string) => {
        probes.terminated.push({ conversationId, reason });
        return null;
      }),
    }),
  };
  return new Proxy(explicit, {
    get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : stub()),
    has: () => true,
  });
});
// Override only findBySessionId; the module also exports clawMetricsFields and
// others that webhook.ts imports, so the rest must come from the real module.
vi.mock("../repositories/agentRunRepository.js", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    agentRunRepository: {
      ...(actual["agentRunRepository"] as Record<string, unknown>),
      findBySessionId: vi.fn(async () => state.run),
    },
  };
});

vi.mock("../crypto.js", () => ({ decrypt: vi.fn(() => "s"), encrypt: vi.fn(() => "a:b:c") }));

vi.mock("../redis.js", () => {
  const store = new Map<string, string>();
  const known: Record<string, unknown> = {
    set: async (...a: unknown[]) => {
      const [k, v] = a as [string, string];
      if (a.includes("NX") && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    },
    get: async (...a: unknown[]) => store.get((a as [string])[0]) ?? null,
    del: async (...a: unknown[]) => (store.delete((a as [string])[0]) ? 1 : 0),
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn } };
});

vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));

// The two middlewares guarding /result. Both are satisfied upstream of anything
// this harness is about, so both pass through.
vi.mock("../lib/service-assertion.js", () => ({
  requireRuntime: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSpacesService: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAnyService: (_req: unknown, _res: unknown, next: () => void) => next(),
  callerService: vi.fn(() => "runtime"),
  serviceAuthHeaders: vi.fn(() => ({})),
  signWithServiceKey: vi.fn(() => "sig"),
  verifyServiceAssertion: vi.fn(() => ({ ok: true })),
}));

vi.mock("../middleware/require-auth.js", () => ({
  requireResultToken: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireUserAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireClawAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// The relooper is a judge, not a trust boundary: its verdict is stubbed so the
// guard and the dispatch below can be driven directly.
vi.mock("../services/goalRelooper.js", () => ({
  recordTurnAndDecide: vi.fn(async () => state.decision),
  normalizeGoalCondition: vi.fn((c: unknown) => String(c ?? "")),
  persistGoalStart: vi.fn(async () => undefined),
  handleSlashCommandBeforeRun: vi.fn(async () => ({ kind: "goalStarted", firstTurnTask: "t", condition: "c" })),
}));

// Provider resolution: the refire asks whether the goal's chosen provider is
// still resolvable for its owner, and the run layer resolves fresh credentials
// for the same user. `state.availableProviders` drives both.
vi.mock("../lib/provider-resolution.js", () => ({
  resolveProvidersForDispatch: vi.fn(async (input: { targetUserId: string }) => {
    probes.resolvedFor.push(input.targetUserId);
    // `providerSeq`, when set, answers DIFFERENTLY per call — that is how the
    // window between the pre-flight check and the run layer's own resolution is
    // reproduced.
    const available = state.providerSeq ? (state.providerSeq.shift() ?? []) : state.availableProviders;
    const configs: Record<string, unknown> = {};
    for (const p of available) configs[p] = { apiKey: `fresh-${p}`, model: "m" };
    return {
      providerConfigs: configs,
      runtimeProviderOrder: [...available],
      resolvedParentProvider: available[0],
      providerScope: {},
      subagentProviderMode: "inherit",
      userDeferredToAgent: false,
      agentProviderOrder: [],
      mentionSpeed: "default",
    };
  }),
  personalProviderDispatch: vi.fn(() => ({})),
}));

vi.mock("../lib/goal-phase.js", () => ({
  postGoalPhase: vi.fn(async () => undefined),
  USE_EPHEMERAL_PROGRESS: false,
}));

vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    probes.runFor.push({ body, who });
    return { ok: true, sessionId: `sess-r${probes.runFor.length}` };
  }),
  cancelRun: vi.fn(async () => ({ ok: true })),
}));

const startRunMock = vi.hoisted(() => ({ fn: null as unknown })) as unknown as { fn: unknown };
vi.mock("../lib/start-run.js", async (orig) => {
  const fn = vi.fn(async (input: Record<string, unknown>) => {
    probes.startRun.push(input);
    return { ok: true, sessionId: `sess-b${probes.startRun.length}` };
  });
  startRunMock.fn = fn;
  return { ...((await orig()) as Record<string, unknown>), startRun: fn };
});

// The reply-posting step the /result handler awaits BEFORE the goal hook. Left
// unmocked it never resolves, so the relooper is never reached.
vi.mock("../surfaces/spaces/attachments.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  prepareAgentResultForPosting: vi.fn(async (text: string) => ({ text, attachments: [] })),
}));

vi.mock("../surfaces/spaces/post-message.js", () => ({
  postAgentMessage: vi.fn(async (_bot: unknown, msg: Record<string, unknown>) => {
    probes.posted.push(msg);
    return { ok: true, messageId: "m-1" };
  }),
  editAgentMessage: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/session-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getSession: vi.fn(async () => state.ctx),
  setSession: vi.fn(async () => undefined),
  getSessionByConv: vi.fn(async () => state.ctx),
  resolveSessionContext: vi.fn(async () => state.ctx),
}));

vi.mock("../lib/spaces-agent-client.js", () => ({
  findPrincipalById: vi.fn(async () => null),
  primeAgentAuthFromEvent: vi.fn(async () => null),
  getSpacesAuthForAgent: vi.fn(async () => null),
  getAgentAuth: vi.fn(async () => null),
}));

vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/s"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));

const { normalizeGoalRunPayload } = await import("../lib/goal-run-payload.js");
const { webhookRouter } = await import("./webhook.js");

let baseUrl: string;
let server: ReturnType<typeof express>;

beforeAll(async () => {
  server = express();
  server.use(
    express.json({
      verify: (req: express.Request, _res: express.Response, buf: Buffer) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  server.use("/webhook", webhookRouter);
  const listener = server.listen(0);
  await new Promise<void>((resolve) => listener.on("listening", resolve));
  const address = listener.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  (server as unknown as { _listener: unknown })._listener = listener;
});

afterAll(async () => {
  const listener = (server as unknown as { _listener?: { close: (cb: () => void) => void } })._listener;
  if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
});

/** A stored runPayload shaped like the mention writer's — the widest of the three. */
const MENTION_SHAPED_PAYLOAD = {
  task: "turn 1",
  context: "ctx",
  conversationId: "conv-1",
  channelId: "c-1",
  agentSlug: "helper",
  eventType: "USER_MENTIONED",
  callbackUrl: "http://claw.invalid/claw/api/v1/webhook/result",
  progressUrl: "http://claw.invalid/claw/api/v1/webhook/progress",
  provider: "claude",
  providerOrder: ["claude", "openai"],
  providerOverride: { provider: "claude" },
  // The credential material the mention writer persists today.
  providerConfigs: { claude: { apiKey: "sk-PLAINTEXT-SECRET", model: "sonnet" } },
  agentConfig: { replyFormat: "markdown" },
  skills: [{ name: "s1", content: "..." }],
  recordingRefs: [{ attachmentId: "abcdefgh", fileName: "v.mp4", mimeType: "video/mp4", fileSize: 10 }],
  fastMode: false,
};

const OWNER = {
  userId: "u-1",
  orgId: "org-1",
  agentSlug: "helper",
  conversationId: "conv-1",
  workspaceId: "ws-1",
};

function continueDecision(over: Record<string, unknown> = {}) {
  return {
    kind: "continue",
    owner: { ...OWNER },
    runPayload: normalizeGoalRunPayload({ ...MENTION_SHAPED_PAYLOAD }),
    nextTurnTask: "turn 2 task",
    replyToUser: "still working",
    ...over,
  };
}

/** POST a finished turn to /webhook/result and return what it dispatched. */
async function finishTurn(sessionId = "s-1") {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.posted.length = 0;
  const res = await fetch(`${baseUrl}/webhook/result`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-session-token": "tok" },
    body: JSON.stringify({
      sessionId,
      status: "completed",
      result: "I made progress on the goal.",
    }),
  });
  const count = () => probes.runFor.length + probes.startRun.length + probes.posted.length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return { status: res.status, runs: probes.runFor, viaBoundary: probes.startRun, posted: probes.posted };
}

beforeEach(() => {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.posted.length = 0;
  probes.resolvedFor.length = 0;
  probes.terminated.length = 0;
  state.availableProviders = ["claude", "openai"];
  state.providerSeq = null;
  state.decision = continueDecision();
  // The AgentRun row the real actor resolver seals from. Agrees with OWNER.
  state.run = { userId: "u-1", orgId: "org-1", agentSlug: "helper" };
  state.ctx = {
    conversationId: "conv-1",
    agentSlug: "helper",
    agentOrgId: "org-1",
    agentId: "agent-1",
    senderId: "u-1",
    channelId: "c-1",
    channelName: "c-1",
    task: "turn 1",
    mentionedUserId: "bot-1",
    spacesAppId: "app-1",
    spacesAppUserId: "bot-1",
    responseMode: "conversation",
    bot: { clawAgentId: "agent-1", workspaceId: "ws-1" },
  };
});

describe("the goal refire dispatches turn N through the shared boundary", () => {
  it("dispatches via dispatchSpacesRun, never runFor", async () => {
    const { runs, viaBoundary } = await finishTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("sends identity as an argument, taken from the goal row", async () => {
    const { viaBoundary } = await finishTurn();
    const input = viaBoundary[0]!;
    expect(input["authenticatedUserId"]).toBe("u-1");
    expect(input["headerOrgId"]).toBe("org-1");
    expect(input["headerWorkspaceId"]).toBe("ws-1");
    const body = input["body"] as Record<string, unknown>;
    expect(body).not.toHaveProperty("userId");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("workspaceId");
  });

  it("carries a sealed goalRefire actor", async () => {
    const { viaBoundary } = await finishTurn();
    const { isVerifiedActor } = await import("../lib/run-actor.js");
    const actor = viaBoundary[0]!["actor"];
    expect(isVerifiedActor(actor)).toBe(true);
    expect(actor).toMatchObject({ kind: "goalRefire", userId: "u-1", orgId: "org-1" });
  });

  it("takes the next turn's task from the relooper, not the stored payload", async () => {
    const { viaBoundary } = await finishTurn();
    expect((viaBoundary[0]!["body"] as Record<string, unknown>)["task"]).toBe("turn 2 task");
  });

  it("replays the allowlisted fields", async () => {
    const { viaBoundary } = await finishTurn();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["context"]).toBe("ctx");
    expect(body["eventType"]).toBe("USER_MENTIONED");
    expect(body["callbackUrl"]).toContain("/webhook/result");
    expect(body["progressUrl"]).toContain("/webhook/progress");
  });
});

describe("credentials are never replayed — the Stage 2 security change", () => {
  it("drops providerConfigs, so no plaintext key reaches the run", async () => {
    // Inverted from Stage 1, where this body carried sk-PLAINTEXT-SECRET.
    const { viaBoundary } = await finishTurn();
    const input = viaBoundary[0]!;
    expect(input["body"]).not.toHaveProperty("providerConfigs");
    expect(JSON.stringify(input)).not.toContain("sk-PLAINTEXT-SECRET");
  });

  it("re-resolves providers for the goal's OWNER, per turn", async () => {
    const { viaBoundary } = await finishTurn();
    // The boundary opted in, and with the proven subject.
    expect(viaBoundary[0]!["resolveProvidersForUserId"]).toBe("u-1");
    // And the refire's own availability check resolved for the same user.
    expect(probes.resolvedFor).toContain("u-1");
  });

  it("drops the fields the goalRefire grant does not allow", async () => {
    // Inverted from Stage 1. agentConfig and skills are reconstructed from the
    // agent row; recordingRefs belong to turn 1's message.
    const body = (await finishTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body).not.toHaveProperty("agentConfig");
    expect(body).not.toHaveProperty("skills");
    expect(body).not.toHaveProperty("recordingRefs");
  });

  it("keeps provider SELECTION, which carries no secret", async () => {
    const body = (await finishTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["provider"]).toBe("claude");
    expect(body["providerOrder"]).toEqual(["claude", "openai"]);
    expect(body["providerOverride"]).toEqual({ provider: "claude" });
  });
});

describe("provider intent is enforced, never silently downgraded", () => {
  it("ends the goal when the chosen provider is no longer resolvable", async () => {
    state.availableProviders = ["openai"]; // claude disconnected
    const { runs, viaBoundary } = await finishTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
    expect(probes.terminated).toHaveLength(1);
    expect(probes.terminated[0]!.reason).toContain("claude");
  });

  it("does not fall back to another provider or the platform default", async () => {
    state.availableProviders = [];
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
  });

  it("binds the intent to the configs the run will actually use", async () => {
    // The pre-flight and the run layer resolve separately, so a credential
    // revoked in between must not land the run on another provider. First
    // answer: claude is there, so the pre-flight passes. Second: it is gone, and
    // the run layer is the one that has to refuse.
    state.providerSeq = [["claude"], []];
    const { viaBoundary } = await finishTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]!["resolveProvidersForUserId"]).toBe("u-1");
    // Every resolution was for the goal's owner, never anyone else.
    expect(probes.resolvedFor.every((u) => u === "u-1")).toBe(true);
  });

  it("ends the goal when the boundary refuses, rather than retrying forever", async () => {
    // Any refusal, not just a provider one: an active row whose refire keeps
    // being refused would spin silently.
    (startRunMock.fn as { mockResolvedValueOnce: (v: unknown) => void })
      .mockResolvedValueOnce({ ok: false, status: 409, error: "nope" });
    await finishTurn();
    expect(probes.terminated).toHaveLength(1);
    expect(probes.terminated[0]!.reason).toContain("could not be started");
  });

  it("proceeds when the chosen provider is still resolvable", async () => {
    state.availableProviders = ["claude"];
    const { viaBoundary } = await finishTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(probes.terminated).toHaveLength(0);
  });

  it("a goal that named no provider is unaffected", async () => {
    const payload = { ...MENTION_SHAPED_PAYLOAD } as Record<string, unknown>;
    delete payload["provider"];
    delete payload["providerOverride"];
    state.decision = continueDecision({ runPayload: normalizeGoalRunPayload(payload) });
    state.availableProviders = [];
    const { viaBoundary } = await finishTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(probes.terminated).toHaveLength(0);
  });
});

describe("the stored payload is normalised, and unknown fields fail closed", () => {
  it("ends the goal on an unsupported stored field", async () => {
    // Inverted from Stage 1, where it passed straight through.
    state.decision = continueDecision({
      runPayload: normalizeGoalRunPayload({ ...MENTION_SHAPED_PAYLOAD, someFutureField: "whatever" }),
    });
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
    expect(probes.terminated).toHaveLength(1);
    expect(probes.terminated[0]!.reason).toContain("someFutureField");
  });

  it("never lets the stored payload's identity override the row's", async () => {
    state.decision = continueDecision({
      runPayload: normalizeGoalRunPayload({
        ...MENTION_SHAPED_PAYLOAD,
        userId: "u-IMPOSTOR",
        orgId: "org-IMPOSTOR",
      }),
    });
    const { viaBoundary } = await finishTurn();
    const input = viaBoundary[0]!;
    expect(input["authenticatedUserId"]).toBe("u-1");
    expect(JSON.stringify(input)).not.toContain("IMPOSTOR");
  });
});

describe("the refire carries everything the SDLC hub context is derived from", () => {
  /**
   * agentConfig is dropped from the replay, and that cannot lose a goal's SDLC
   * context: prepareRun discards the STORED sdlcContext/sdlcRepository outright
   * ("SDLC context comes only from this request", lib/start-run.ts) and
   * re-derives from resolveSdlcHubContextForUser(userId, channelId,
   * conversationId, workspaceId).
   *
   * These assert the refire supplies all four, from trusted sources. They do
   * NOT exercise the derivation itself — that needs the real prepareRun, which
   * this harness stubs. See the gap noted in the report.
   */
  it("supplies the four inputs the derivation needs, each from a trusted source", async () => {
    const { viaBoundary } = await finishTurn();
    const input = viaBoundary[0]!;
    const body = input["body"] as Record<string, unknown>;
    // userId: the goal row's owner, as an argument rather than a body field.
    expect(input["authenticatedUserId"]).toBe("u-1");
    // workspaceId: the row's column, via the trusted header channel.
    expect(input["headerWorkspaceId"]).toBe("ws-1");
    // conversationId: re-stated from the row, not trusted from the blob.
    expect(body["conversationId"]).toBe("conv-1");
    // channelId: replayed — without it resolveSdlcHubContextForUser returns
    // undefined early, so it has to survive the allowlist.
    expect(body["channelId"]).toBe("c-1");
  });

  it("does not carry a stale agentConfig that could shadow the derived context", async () => {
    const body = (await finishTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body).not.toHaveProperty("agentConfig");
  });

  it("re-states the conversation from the row even when the blob disagrees", async () => {
    state.decision = continueDecision({
      runPayload: normalizeGoalRunPayload({ ...MENTION_SHAPED_PAYLOAD, conversationId: "conv-STALE" }),
    });
    const body = (await finishTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["conversationId"]).toBe("conv-1");
  });
});

describe("the owner/actor equality guard", () => {
  it.each([
    ["user", { userId: "u-OTHER" }],
    ["org", { orgId: "org-OTHER" }],
    ["agent", { agentSlug: "other-agent" }],
  ])("refuses the refire when the %s disagrees with the finishing run", async (_label, over) => {
    state.decision = continueDecision({ owner: { ...OWNER, ...over } });
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
  });

  it("refuses when the goal's conversation is not the finishing run's", async () => {
    state.decision = continueDecision({ owner: { ...OWNER, conversationId: "conv-OTHER" } });
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
  });

  it("refuses when the finishing run has no owner to prove", async () => {
    state.run = { userId: null, orgId: null, agentSlug: "helper" };
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
  });

  it("refuses when the goal row itself names no owner", async () => {
    state.decision = continueDecision({ owner: { ...OWNER, userId: "", orgId: "" } });
    const { runs, viaBoundary } = await finishTurn();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(0);
  });
});

describe("no execution path bypasses the boundary", () => {
  it("never calls runFor, on success or on any refusal", async () => {
    // finishTurn resets the probes, so each scenario is checked on its own
    // rather than relying on whatever the last one left behind.
    expect((await finishTurn()).runs).toHaveLength(0);                       // success

    state.availableProviders = [];
    expect((await finishTurn()).runs).toHaveLength(0);                       // provider refusal

    state.availableProviders = ["claude", "openai"];
    state.decision = continueDecision({ owner: { ...OWNER, userId: "u-OTHER" } });
    expect((await finishTurn()).runs).toHaveLength(0);                       // ownership refusal

    state.decision = continueDecision({
      runPayload: normalizeGoalRunPayload({ ...MENTION_SHAPED_PAYLOAD, nope: 1 }),
    });
    expect((await finishTurn()).runs).toHaveLength(0);                       // unsupported field
  });
});
