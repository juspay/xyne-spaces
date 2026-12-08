import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * A route harness for the chain-workflow handoff — the next-agent dispatch that
 * POST /webhook/result fires when a workflow edge matches.
 *
 * It boots the REAL webhookRouter and drives the REAL /result handler. The
 * workflow definition is supplied as data, not stubbed, so the real parser
 * (`parseChainWorkflowDefinition`) and the real edge selector
 * (`selectNextWorkflowEdge`, local to webhook.ts) both execute — the edge below
 * carries no conditions, which `resolveChainEdgeMode` resolves to "always", so
 * no LLM judge is involved.
 *
 * What is under test is the boundary: that a handoff dispatches through
 * dispatchSpacesRun with a `chainHandoff` actor, that its identity comes from
 * the finishing run rather than the target agent, and that the two fields
 * `agentTrigger` could never carry — eventType and progressUrl — survive.
 */

const probes = vi.hoisted(() => ({
  /** Today's direct path. */
  runFor: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  /** The shared boundary ends up here. */
  startRun: [] as Array<Record<string, unknown>>,
  /** registerRunRecovery calls — asserted, not swallowed. */
  recovery: [] as Array<Record<string, unknown>>,
  /** Sessions registered for the handed-off run. */
  sessions: [] as Array<{ sessionId: string; ctx: Record<string, unknown> }>,
}));

const state = vi.hoisted(() => ({
  /** The AgentRun row the real actor resolver seals the principal from. */
  run: null as null | Record<string, unknown>,
  /** The session context /result resolves for the FINISHING run. */
  ctx: null as null | Record<string, unknown>,
  /** The org the target-agent row comes back in. */
  targetOrgId: "org-1",
  /** The agent row's config. Site 5 reads chain.onFailure from here. */
  agentConfig: null as unknown,
  /** Set => the run layer refuses, to prove a boundary refusal is terminal. */
  startRunRefusal: null as null | Record<string, unknown>,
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
      findUnique: vi.fn(async () => ({ id: "agent-1", slug: "previous", name: "Previous", orgId: "org-1", spacesAppId: null, isDefault: false, config: null })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
  },
}));

/** A two-node workflow whose single edge has no conditions ⇒ mode "always". */
const WORKFLOW_DEFINITION = {
  nodes: [
    { id: "n1", agentSlug: "previous" },
    { id: "n2", agentSlug: "target", taskTemplate: "Continue: {{result}}" },
  ],
  edges: [{ id: "e1", fromNodeId: "n1", toNodeId: "n2" }],
  maxDepth: 6,
};

vi.mock("../repositories/index.js", () => {
  const stub = (overrides: Record<string, unknown> = {}) =>
    new Proxy(overrides, {
      get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => null)),
      has: () => true,
    });
  const explicit: Record<string, unknown> = {
    agentRunRepository: stub({ findBySessionId: vi.fn(async () => state.run) }),
    agentChainWorkflowRepository: stub({
      findActiveWorkflowForChannel: vi.fn(async () => ({
        workflowId: "wf-1",
        workflow: { definition: WORKFLOW_DEFINITION },
      })),
    }),
    // The TARGET agent row. Its org is deliberately separate state: the subject
    // must never be derived from it, and diverging it proves that.
    agentRepository: stub({
      findBySlug: vi.fn(async (slug: string) => ({
        id: `agent-${slug}`,
        slug,
        name: slug,
        orgId: state.targetOrgId,
        spacesAppId: null,
        enabled: true,
        config: state.agentConfig,
      })),
    }),
  };
  return new Proxy(explicit, {
    get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : stub()),
    has: () => true,
  });
});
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
    smembers: async () => [],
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

// No goal for this conversation, so the relooper hook stays out of the way.
vi.mock("../services/goalRelooper.js", () => ({
  recordTurnAndDecide: vi.fn(async () => null),
  normalizeGoalCondition: vi.fn((c: unknown) => String(c ?? "")),
  persistGoalStart: vi.fn(async () => undefined),
  handleSlashCommandBeforeRun: vi.fn(async () => ({ kind: "goalStarted", firstTurnTask: "t", condition: "c" })),
}));

vi.mock("../lib/provider-resolution.js", () => ({
  resolveProvidersForDispatch: vi.fn(async () => ({
    providerConfigs: { claude: { apiKey: "fresh", model: "m" } },
    runtimeProviderOrder: ["claude"],
    resolvedParentProvider: "claude",
    providerScope: {},
    subagentProviderMode: "inherit",
    userDeferredToAgent: false,
    agentProviderOrder: [],
    mentionSpeed: "default",
  })),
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

vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    // Recorded before the refusal check, so "reached the boundary and was
    // refused" stays distinguishable from "never reached it".
    probes.startRun.push(input);
    if (state.startRunRefusal) return state.startRunRefusal;
    return { ok: true, sessionId: `sess-b${probes.startRun.length}` };
  }),
}));

// Run durability. Mocked so the queue-backed worker does not run, RECORDED so a
// regression that skipped registration fails.
// Spread from the real module: webhook.ts also imports classifyRunRecoveryCallback
// and friends from here, and a factory that omits them makes the handler throw
// long before the chain. Only the registration itself is replaced.
vi.mock("../queue/run-recovery-worker.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  registerRunRecovery: vi.fn(async (params: Record<string, unknown>) => {
    probes.recovery.push(params);
  }),
}));

vi.mock("../lib/spaces-bot.js", () => ({
  botUserIdFor: vi.fn(async () => "bot-target"),
  botBearer: vi.fn(async () => "bearer"),
  spacesBotUrl: vi.fn(() => "https://spaces.invalid"),
}));

vi.mock("../surfaces/spaces/attachments.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  prepareAgentResultForPosting: vi.fn(async (text: string) => ({ text, attachments: [] })),
}));

vi.mock("../surfaces/spaces/post-message.js", () => ({
  postAgentMessage: vi.fn(async () => ({ ok: true, messageId: "m-1" })),
  editAgentMessage: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../surfaces/spaces/client.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  spacesAppFetch: vi.fn(async () => ({ messageId: "posted-1" })),
  spacesAppFetchGet: vi.fn(async () => ({})),
  emitAgentWorkingSignal: vi.fn(async () => undefined),
}));

vi.mock("../lib/session-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getSession: vi.fn(async () => state.ctx),
  setSession: vi.fn(async (sessionId: string, ctx: Record<string, unknown>) => {
    probes.sessions.push({ sessionId, ctx });
  }),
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

/** POST a finished chain turn to /webhook/result and return what it handed off. */
async function finishChainTurn(sessionId = "s-1") {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.recovery.length = 0;
  probes.sessions.length = 0;
  const res = await fetch(`${baseUrl}/webhook/result`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-session-token": "tok" },
    body: JSON.stringify({
      sessionId,
      status: "completed",
      result: "Previous agent finished its part.",
      toolsUsed: [],
    }),
  });
  const count = () => probes.runFor.length + probes.startRun.length + probes.recovery.length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return { status: res.status, runs: probes.runFor, viaBoundary: probes.startRun };
}

beforeEach(() => {
  state.startRunRefusal = null;
  state.targetOrgId = "org-1";
  state.agentConfig = null;
  // The finishing run's row. Agrees with the session below.
  state.run = { userId: "u-sender", orgId: "org-1", agentSlug: "previous" };
  state.ctx = {
    conversationId: "conv-1",
    agentSlug: "previous",
    agentOrgId: "org-1",
    agentId: "agent-1",
    agentName: "Previous",
    senderId: "u-sender",
    senderName: "Sender",
    channelId: "c-1",
    channelName: "c-1",
    task: "the original request",
    rootTask: "the original request",
    mentionedUserId: "bot-1",
    spacesAppId: "app-1",
    spacesAppUserId: "bot-1",
    responseMode: "conversation",
    workspaceId: "ws-1",
    bot: { clawAgentId: "agent-1", workspaceId: "ws-1" },
  };
});

describe("the chain handoff dispatches the next agent through the shared boundary", () => {
  it("goes through dispatchSpacesRun, not the direct runFor call", async () => {
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("carries a sealed chainHandoff actor from the finishing run", async () => {
    const { viaBoundary } = await finishChainTurn();
    expect(viaBoundary[0]!["actor"]).toMatchObject({
      kind: "chainHandoff",
      userId: "u-sender",
      orgId: "org-1",
      agentSlug: "previous",
      parentSessionId: "s-1",
    });
  });

  it("acts for the sender, in the finishing run's org", async () => {
    const { viaBoundary } = await finishChainTurn();
    expect(viaBoundary[0]).toMatchObject({
      authenticatedUserId: "u-sender",
      headerOrgId: "org-1",
    });
  });

  it("carries eventType APP_MENTIONED and progressUrl — what agentTrigger could not", async () => {
    // These two are the reason chainHandoff exists. agentTrigger grants neither,
    // so the boundary accepting them IS the proof the right actor was used.
    const body = (await finishChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["eventType"]).toBe("APP_MENTIONED");
    expect(body["progressUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/progress");
    expect(body["callbackUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/result");
  });

  it("sends no userId or orgId in the body", async () => {
    const body = (await finishChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("hands the next agent its task, the previous output and the thread", async () => {
    const body = (await finishChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    // The task comes from the edge template, interpolated with {{result}}.
    expect(body["task"]).toBe("Continue: Previous agent finished its part.");
    expect(body["agentSlug"]).toBe("target");
    expect(body["conversationId"]).toBe("conv-1");
    expect(body["channelId"]).toBe("c-1");
    // The handoff context pins the human's original request for a later hop.
    expect(String(body["context"])).toContain("the original request");
  });

  it("reaches the run layer as a chainHandoff internal run", async () => {
    // Named for what it checks. The ownership backstop itself runs INSIDE
    // startRun, which this harness mocks, so nothing here executes it — the
    // grant that keeps it on (skipOwnershipBackstop: false) is pinned in
    // lib/run-actor.test.ts, and the live inputs are argued from the code path
    // rather than observed. What this asserts is the handoff arriving as the
    // right kind, which is what selects that grant.
    const { viaBoundary } = await finishChainTurn();
    const actor = viaBoundary[0]!["actor"] as { kind: string };
    expect(actor.kind).toBe("chainHandoff");
    expect(viaBoundary[0]!["isInternalRun"]).toBe(true);
  });

  it("registers the handed-off run for recovery, with its payload unchanged", async () => {
    await finishChainTurn();
    expect(probes.recovery).toHaveLength(1);
    const reg = probes.recovery[0]!;
    // sess-b* is the boundary's session; sess-r* is runFor's.
    expect(String(reg["rootSessionId"])).toMatch(/^sess-b/);
    // The recovery payload is its own literal and still carries identity plus a
    // traceId the dispatch body never sent. Pinned, not changed: the retry path
    // is a separate run-start outside this boundary (tracked follow-up).
    expect(reg["dispatchPayload"]).toMatchObject({
      userId: "u-sender",
      orgId: "org-1",
      agentSlug: "target",
      eventType: "APP_MENTIONED",
      conversationId: "conv-1",
    });
    expect(reg["dispatchPayload"]).toHaveProperty("traceId");
  });

  it("registers the next agent's session under the boundary's sessionId", async () => {
    await finishChainTurn();
    const registered = probes.sessions.find((s) => s.sessionId.startsWith("sess-b"));
    expect(registered).toBeDefined();
    expect(registered!.ctx).toMatchObject({
      agentSlug: "target",
      senderId: "u-sender",
      chainDepth: 1,
      rootAgentSlug: "previous",
      workflowId: "wf-1",
    });
  });
});

describe("the handoff's subject is never the target agent's", () => {
  it("takes the subject org from the session even when the target row disagrees", async () => {
    // In production `findBySlug(targetAgentSlug, ctx.agentOrgId)` is org-scoped,
    // so the row cannot come back in another org — this forces the state anyway,
    // because that makes the two sources distinguishable. The subject must be
    // the session's org, and the target row must contribute nothing but a slug.
    state.targetOrgId = "org-OTHER";
    const { viaBoundary } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]).toMatchObject({
      authenticatedUserId: "u-sender",
      headerOrgId: "org-1",
    });
    // And the target's org never reaches the run, not even in the body.
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["orgId"]).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("org-OTHER");
    expect(body["agentSlug"]).toBe("target");
  });

  it("falls back when the finishing run's owner is not the sender", async () => {
    state.run = { userId: "u-OTHER", orgId: "org-1", agentSlug: "previous" };
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("falls back when the finishing run's org is not the session's", async () => {
    state.run = { userId: "u-sender", orgId: "org-OTHER", agentSlug: "previous" };
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("falls back when no actor can be sealed from the run row", async () => {
    state.run = null;
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who["actor"]).toBeUndefined();
  });
});

describe("a boundary refusal is terminal", () => {
  it("does not retry through runFor when the boundary refuses", async () => {
    state.startRunRefusal = { ok: false, status: 403, error: "subject mismatch" };
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("registers no recovery and no session for a refused handoff", async () => {
    state.startRunRefusal = { ok: false, status: 403, error: "subject mismatch" };
    await finishChainTurn();
    expect(probes.recovery).toHaveLength(0);
    expect(probes.sessions.filter((s) => s.ctx["agentSlug"] === "target")).toHaveLength(0);
  });
});

describe("the chain's own gates still decide whether a handoff happens", () => {
  it("hands off nothing when no workflow edge matches this agent", async () => {
    // The finishing agent is not a node in the workflow, so there is no
    // outgoing edge to follow.
    state.ctx = { ...(state.ctx as Record<string, unknown>), agentSlug: "not-in-workflow", rootAgentSlug: "not-in-workflow" };
    state.run = { userId: "u-sender", orgId: "org-1", agentSlug: "not-in-workflow" };
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("hands off nothing once the chain hits its depth limit", async () => {
    state.ctx = { ...(state.ctx as Record<string, unknown>), chainDepth: 6 };
    const { viaBoundary, runs } = await finishChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });
});

/**
 * Site 5 — the failure chain. A chain workflow's `onFailure.triggerAgent`,
 * dispatched from the same /webhook/result handler when the previous agent
 * FAILED. It shares this harness because it is the same route and the same
 * chain-workflow feature; what differs is the terminal status and that it reads
 * `chain.onFailure` off the agent row's config.
 */
async function failChainTurn(sessionId = "s-1") {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.recovery.length = 0;
  probes.sessions.length = 0;
  const res = await fetch(`${baseUrl}/webhook/result`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-session-token": "tok" },
    body: JSON.stringify({ sessionId, status: "failed", error: "the agent blew up" }),
  });
  const count = () => probes.runFor.length + probes.startRun.length + probes.recovery.length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return { status: res.status, runs: probes.runFor, viaBoundary: probes.startRun };
}

describe("site 5: the failure chain escalates through the shared boundary", () => {
  beforeEach(() => {
    state.agentConfig = { chain: { onFailure: { triggerAgent: "escalator" } } };
  });

  it("dispatches via dispatchSpacesRun, not the direct runFor call", async () => {
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("carries the sealed agentTrigger actor from the failed run", async () => {
    const { viaBoundary } = await failChainTurn();
    expect(viaBoundary[0]!["actor"]).toMatchObject({
      kind: "agentTrigger",
      userId: "u-sender",
      orgId: "org-1",
      agentSlug: "previous",
    });
  });

  it("acts for the sender, in the failed run's org", async () => {
    const { viaBoundary } = await failChainTurn();
    expect(viaBoundary[0]).toMatchObject({ authenticatedUserId: "u-sender", headerOrgId: "org-1" });
  });

  it("carries progressUrl — the one field this migration needed", async () => {
    // agentTrigger granted only callbackUrl before Site 5. Without PROGRESS the
    // boundary would refuse this body outright, so the field arriving IS the
    // proof the grant covers it.
    const body = (await failChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["progressUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/progress");
    expect(body["callbackUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/result");
  });

  it("sends no userId or orgId in the body", async () => {
    const body = (await failChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("names the escalation agent and describes the failure", async () => {
    const body = (await failChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["agentSlug"]).toBe("escalator");
    expect(String(body["task"])).toContain("the agent blew up");
    expect(body["channelId"]).toBe("c-1");
  });

  it("sends no eventType and no conversationId, so the backstop stays inert", async () => {
    // This is why agentTrigger keeps skipOwnershipBackstop: false — the check
    // cannot fire for a body with no conversation, so no exemption is needed.
    const body = (await failChainTurn()).viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["eventType"]).toBeUndefined();
    expect(body["conversationId"]).toBeUndefined();
  });

  it("is still an internal run, as the direct call was", async () => {
    const { viaBoundary } = await failChainTurn();
    expect(viaBoundary[0]!["isInternalRun"]).toBe(true);
  });

  it("starts nothing when no failure chain is configured", async () => {
    state.agentConfig = null;
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });
});

describe("site 5: identity divergence keeps today's call, refusal does not", () => {
  beforeEach(() => {
    state.agentConfig = { chain: { onFailure: { triggerAgent: "escalator" } } };
  });

  it("falls back when the failed run's owner is not the sender", async () => {
    state.run = { userId: "u-OTHER", orgId: "org-1", agentSlug: "previous" };
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who).toMatchObject({ userId: "u-sender" });
  });

  it("falls back when the failed run's org is not the session's", async () => {
    state.run = { userId: "u-sender", orgId: "org-OTHER", agentSlug: "previous" };
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("falls back when no actor can be sealed from the failed run", async () => {
    state.run = null;
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who["actor"]).toBeUndefined();
  });

  it("does not retry through runFor when the boundary refuses", async () => {
    state.startRunRefusal = { ok: false, status: 403, error: "subject mismatch" };
    const { viaBoundary, runs } = await failChainTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });
});
