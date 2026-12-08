import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two places a Spaces run used to take its identity from something that is
 * not evidence of identity.
 *
 * These were source-reading pins until the XYNE-67486 split gave the handlers a
 * module of their own. They now call the REAL handleWebhook and the REAL
 * drainNextQueued and assert on what reaches the run boundary, so a regression
 * has to change behaviour to get past them rather than just move a line of text.
 *
 * Only the data layer and the outbound edges are stubbed. Identity resolution,
 * the mention refusal, the twin fan-out and both drains run for real.
 */

const state = vi.hoisted(() => ({
  /** Spaces identity -> canonical Claw user. Anything absent is unresolvable. */
  identities: { "spaces-sender": "u-sender", "spaces-mentioned": "u-mentioned" } as Record<string, string>,
  agentSlug: "digital-twin",
  queued: null as unknown,
  /** null => conversation busy, so the dispatch enqueues instead of running. */
  slotToken: "slot-token" as string | null,
  /** Set => the run layer refuses, to prove a drain refusal is not retried. */
  startRunRefusal: null as null | Record<string, unknown>,
}));

const probes = vi.hoisted(() => ({
  startRun: [] as Array<Record<string, unknown>>,
  runFor: [] as Array<{ dispatch: Record<string, unknown>; opts: Record<string, unknown> }>,
  posted: [] as Array<Record<string, unknown>>,
  releasedSlots: [] as unknown[],
  droppedNotices: [] as unknown[],
  /** What was written onto the queue — the only way to test the WRITER half. */
  enqueued: [] as Array<Record<string, unknown>>,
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
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 1,
    runRecoveryTimeoutMs: 1000,
    runRecoveryBackoffMs: 10,
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "test-trace-id",
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () => ({
        id: "agent-1",
        slug: state.agentSlug,
        name: "Twin",
        orgId: "org-1",
        spacesAppId: null,
        isDefault: false,
        config: null,
      })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
  },
}));

// Everything else the dispatch tail touches in the data layer, auto-stubbed.
// None of it can manufacture an identity: every assertion below is about which
// userId reaches a run boundary, and that value is produced only by the real
// resolution code under test.
vi.mock("../repositories/index.js", () => {
  const explicit: Record<string, unknown> = {
    agentRepository: {
      findBySpacesAppId: vi.fn(async () => null),
      findBySlug: vi.fn(async () => null),
      findByAppUserId: vi.fn(async () => null),
      findBySlugWithRelations: vi.fn(async () => null),
    },
    userRepository: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      findById: vi.fn(async (id: string) => ({
        id,
        email: `${id}@example.invalid`,
        digitalTwinEnabled: true,
        digitalTwinRespondPolicy: "always",
      })),
    },
  };
  const empty = new Proxy({}, { get: () => vi.fn(async () => null) });
  return new Proxy(explicit, { get: (t, k: string) => (k in t ? t[k] : empty), has: () => true });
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
    exists: async (...a: unknown[]) => (store.has((a as [string])[0]) ? 1 : 0),
    lrange: async () => [],
    keys: async () => [],
    hgetall: async () => ({}),
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn } };
});

vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => state.identities[id]),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-sender"),
  ensureUserExists: vi.fn(async () => null),
  orgIdForSpacesUser: vi.fn(async () => "org-1"),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));

vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveAgentSpacesAuth: vi.fn(async () => ({ agentToken: "at", workspaceId: "ws-1" })),
  resolveUserSpacesAuth: vi.fn(async () => null),
  clawAgentIdForSlug: vi.fn(async () => "agent-1"),
}));

vi.mock("../services/twinMentionIntake.js", () => ({ twinGateAllowsDispatch: vi.fn(async () => true) }));

vi.mock("../lib/provider-resolution.js", () => ({
  resolveProvidersForDispatch: vi.fn(async () => ({
    runtimeProviderOrder: ["claude"],
    resolvedParentProvider: "claude",
    // Real-looking credential material on purpose: with an empty object the
    // writer's spread omits providerConfigs entirely and every "no credential
    // was stored" assertion below would pass without anything being stripped.
    providerConfigs: { claude: { apiKey: "sk-RESOLVED-AT-DISPATCH" } },
    providerScope: {},
    subagentProviderMode: "inherit",
    userDeferredToAgent: false,
    agentProviderOrder: [],
    mentionSpeed: "default",
  })),
  personalProviderDispatch: vi.fn(() => ({})),
}));

vi.mock("../lib/resolved-agent.js", () => ({
  toResolvedAgent: vi.fn(async (row: { id: string; slug: string; orgId: string }) => ({
    id: row.id,
    slug: row.slug,
    name: row.slug,
    orgId: row.orgId,
    spacesAppId: null,
    spacesAppUserId: "bot-1",
    isDefault: false,
    bot: { clawAgentId: row.id, workspaceId: "ws-1" },
    config: null,
  })),
}));

// The run boundaries. handleWebhook and the conversation-mode drain both reach
// startRun (the latter through dispatchSpacesRun); the stored-payload/twin drain
// still calls runFor directly. Both capture instead of running.
vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    // Recorded before the refusal check, so "reached the boundary and was
    // refused" stays distinguishable from "never reached it".
    probes.startRun.push(input);
    if (state.startRunRefusal) return state.startRunRefusal;
    return { ok: true, sessionId: `sess-${probes.startRun.length}` };
  }),
}));

vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (dispatch: Record<string, unknown>, opts: Record<string, unknown>) => {
    probes.runFor.push({ dispatch, opts });
    return { ok: true, sessionId: `sess-q${probes.runFor.length}` };
  }),
  cancelRun: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../surfaces/spaces/post-message.js", () => ({
  postAgentMessage: vi.fn(async (_bot: unknown, msg: Record<string, unknown>) => {
    probes.posted.push(msg);
    return { ok: true, messageId: "m-posted" };
  }),
  editAgentMessage: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/message-queue.js", () => ({
  dequeueMessage: vi.fn(async () => {
    const q = state.queued;
    state.queued = null;
    return q;
  }),
  releaseSlot: vi.fn(async (...a: unknown[]) => {
    probes.releasedSlots.push(a);
  }),
  refreshSlot: vi.fn(async () => undefined),
  queueDepth: vi.fn(async () => 0),
  attachSlotSession: vi.fn(async () => undefined),
  enqueueMessage: vi.fn(async (msg: Record<string, unknown>) => {
    probes.enqueued.push(msg);
    return { enqueued: true, position: 1, deduped: false, full: false };
  }),
  clearQueue: vi.fn(async () => undefined),
  // null => the conversation is busy, which is the only way to reach the
  // enqueue path and therefore the only way to test what gets stored.
  tryAcquireSlot: vi.fn(async () => state.slotToken),
}));

vi.mock("../lib/queue-notice.js", () => ({
  refreshQueueNotice: vi.fn(async () => undefined),
  publishQueueNotice: vi.fn(async () => undefined),
  queueEventFor: vi.fn(() => null),
  queueNoticeTargetFor: vi.fn(async () => ({ conversationId: "conv-q", agentSlug: "digital-twin" })),
  postDroppedNotice: vi.fn(async (...a: unknown[]) => {
    probes.droppedNotices.push(a);
  }),
}));

vi.mock("../lib/session-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  setSession: vi.fn(async () => undefined),
  getSession: vi.fn(async () => null),
  getSessionByConv: vi.fn(async () => null),
  resolveSessionContext: vi.fn(async () => null),
}));

vi.mock("../queue/run-recovery-worker.js", () => ({
  registerRunRecovery: vi.fn(async () => undefined),
  cancelRunRecovery: vi.fn(async () => undefined),
}));

// The thin drain checks the agent is actually in the Spaces workspace before
// dispatching; that is a Spaces lookup, not identity, so it is stubbed to "yes".
vi.mock("../lib/spaces-bot.js", () => ({
  botUserIdFor: vi.fn(async () => "bot-1"),
  botBearer: vi.fn(async () => "bearer"),
  spacesBotUrl: vi.fn(() => "https://spaces.invalid"),
}));

vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));

vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("@prisma/client", () => ({
  Prisma: { JsonNull: Symbol("JsonNull") },
  PrismaClient: class MockPrismaClient {},
}));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/s"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));

const { handleWebhook, drainNextQueued } = await import("../surfaces/spaces/mention-dispatch.js");

/** A minimal express pair: handleWebhook uses body, params, locals and the reply verbs. */
function fakeReqRes(body: unknown, locals: Record<string, unknown>) {
  const res = {
    locals,
    statusCode: 200,
    payload: undefined as unknown,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.payload = b;
      return this;
    },
    type() {
      return this;
    },
    send(b: unknown) {
      this.payload = b;
      return this;
    },
  };
  return { req: { body, params: {}, headers: {} }, res };
}

const agentRow = {
  id: "agent-1",
  slug: "digital-twin",
  name: "Twin",
  orgId: "org-1",
  spacesAppId: null,
  isDefault: false,
  config: null,
};

let convSeq = 0;

/** Drive the real handleWebhook the way POST /agent/:principalId does, then let its async tail settle. */
async function deliver(event: Record<string, unknown>) {
  const { req, res } = fakeReqRes(event, { clawAgentRow: agentRow, spacesEvent: { workspaceId: "ws-1" } });
  await handleWebhook(req as never, res as never);
  const count = () => probes.startRun.length + probes.posted.length;
  for (let quiet = 0, waited = 0; quiet < 3 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return res;
}

const mentionEvent = (eventType: string, extra: Record<string, unknown> = {}) => ({
  eventType,
  payload: {
    userId: "spaces-sender",
    workspaceId: "ws-1",
    channelId: "c-1",
    // A fresh conversation per event: the dispatcher holds a per-conversation
    // slot for a run's duration, so reuse would queue instead of dispatch.
    conversationId: `conv-${++convSeq}`,
    cleanContent: "hello there",
    messageId: `m-${convSeq}`,
    ...extra,
  },
  timestamp: new Date(0).toISOString(),
});

const userIdsSeen = () => [
  ...probes.startRun.map((i) => (i["body"] as { userId?: unknown } | undefined)?.userId),
  ...probes.runFor.map((c) => c.dispatch["userId"]),
];

beforeEach(() => {
  probes.startRun.length = 0;
  probes.runFor.length = 0;
  probes.posted.length = 0;
  probes.releasedSlots.length = 0;
  probes.droppedNotices.length = 0;
  state.queued = null;
  state.agentSlug = "digital-twin";
  state.startRunRefusal = null;
  state.slotToken = "slot-token";
  probes.enqueued.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("an unresolved Spaces mention never becomes a user id", () => {
  // The next two assert real outcomes but no single-point mutation can break
  // them: the refusal and the twin fan-out's own per-user skip each prevent the
  // run independently, and the raw-id mechanism is structurally gone (the
  // dispatchRunForTarget parameter shadows the outer targetUserId, whose only
  // remaining consumer is gated on NOT USER_MENTIONED). Kept as invariant
  // documentation; the load-bearing regression detector is the notice test below.
  it("starts no run when the mentioned user has no Claw identity", async () => {
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-ghost"] }));
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
  });

  it("never uses the raw Spaces id as the run's user", async () => {
    // The original bug: `?? allMentionedIds[0]!` made the Spaces string the
    // userId. That id owns nothing, and it was then written into the queue and
    // the run row as though it did.
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-ghost"] }));
    expect(userIdsSeen()).not.toContain("spaces-ghost");
  });

  it("tells the user instead of failing silently", async () => {
    // The webhook acknowledged before this point, so a bare return would read as
    // the agent ignoring the mention.
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-ghost"] }));
    expect(probes.posted.map((m) => String(m["markdownText"] ?? "")).join("\n")).toContain(
      "not set up in Claw yet",
    );
  });

  it("runs as the sender when the event is not a user mention", async () => {
    await deliver(mentionEvent("APP_MENTIONED"));
    expect(probes.startRun).toHaveLength(1);
    expect((probes.startRun[0]!["body"] as { userId?: unknown }).userId).toBe("u-sender");
  });

  it("still dispatches for a mentioned user who DOES resolve", async () => {
    // The complement of the refusal: the guard must not swallow a good mention.
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    expect(probes.startRun).toHaveLength(1);
    expect((probes.startRun[0]!["body"] as { userId?: unknown }).userId).toBe("u-mentioned");
  });
});

describe("the twin drain takes identity from the queue record, not its payload", () => {
  const storedRecord = (over: Record<string, unknown> = {}) => ({
    conversationId: "conv-q",
    agentSlug: "digital-twin",
    userId: "u-queue",
    orgId: "org-1",
    workspaceId: "ws-1",
    twinUserScopeId: "u-queue",
    // Every real twin record carries one (the writer sets it from the mention),
    // and it is what the drain mints its actor against.
    eventType: "APP_MENTIONED",
    // The blob a previous turn stored in Redis. Whatever wrote it must not get
    // to decide who the run acts as.
    dispatchPayload: { userId: "payload-impostor", orgId: "org-IMPOSTOR", task: "do the thing" },
    sessionContext: { agentSlug: "digital-twin", agentOrgId: "org-1" },
    ...over,
  });

  it("dispatches as the queue record's user, not the payload's", async () => {
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(1);
    expect(probes.startRun[0]!["authenticatedUserId"]).toBe("u-queue");
    expect(probes.startRun[0]!["headerOrgId"]).toBe("org-1");
  });

  it("goes through the shared boundary rather than calling runFor directly", async () => {
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.runFor).toHaveLength(0);
    expect(probes.startRun).toHaveLength(1);
  });

  it("carries a sealed queueReplay actor built from the record's own fields", async () => {
    // queueReplay, not queueDrain: this door replays a stored body, so it has
    // its own grant. The rebuilding drain keeps the thinner one.
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun[0]!["actor"]).toMatchObject({
      kind: "queueReplay",
      userId: "u-queue",
      orgId: "org-1",
      agentSlug: "digital-twin",
    });
  });

  it("lets the payload's identity reach nothing", async () => {
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(JSON.stringify(probes.startRun)).not.toContain("payload-impostor");
    expect(JSON.stringify(probes.startRun)).not.toContain("org-IMPOSTOR");
  });

  it("sends no userId or orgId in the body — identity is an argument", async () => {
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("refuses a queue record with no user rather than dispatching as nobody", async () => {
    state.queued = storedRecord({ userId: undefined });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    // The drain's failure path: hand the slot back and say the message dropped.
    expect(probes.releasedSlots.length).toBeGreaterThan(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });

  it("refuses a record with no org rather than letting the blob's org decide", async () => {
    // This used to be best-effort — `...(msg.orgId ? { orgId } : {})` — so a
    // record without one left the STORED org in the dispatch. Now it fails
    // closed, which is the last place nested identity could decide anything.
    state.queued = storedRecord({ orgId: undefined });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    expect(JSON.stringify(probes.startRun)).not.toContain("org-IMPOSTOR");
    expect(probes.releasedSlots.length).toBeGreaterThan(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });

  it("keeps the replay's own payload while dropping identity from it", async () => {
    state.queued = storedRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(1);
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["task"]).toBe("do the thing");
    expect(body["traceId"]).toBeTruthy();
  });

  it("cannot be overridden by a blob that carries every identity field", async () => {
    state.queued = storedRecord({
      dispatchPayload: {
        userId: "payload-impostor",
        orgId: "org-IMPOSTOR",
        workspaceId: "ws-IMPOSTOR",
        userName: "Impostor",
        userEmail: "impostor@example.invalid",
        senderId: "sender-IMPOSTOR",
        spacesUserId: "spaces-IMPOSTOR",
        task: "do the thing",
      },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(1);
    for (const forged of ["payload-impostor", "org-IMPOSTOR", "ws-IMPOSTOR", "Impostor",
      "impostor@example.invalid", "sender-IMPOSTOR", "spaces-IMPOSTOR"]) {
      expect(JSON.stringify(probes.startRun)).not.toContain(forged);
    }
    expect(probes.startRun[0]!["authenticatedUserId"]).toBe("u-queue");
  });
});

describe("a drained twin replays no credential and re-resolves its own", () => {
  const withBlob = (payload: Record<string, unknown>) => ({
    conversationId: "conv-q",
    agentSlug: "digital-twin",
    userId: "u-queue",
    orgId: "org-1",
    eventType: "APP_MENTIONED",
    twinUserScopeId: "u-queue",
    dispatchPayload: payload,
    sessionContext: { agentSlug: "digital-twin", agentOrgId: "org-1" },
  });

  it("drops a stored providerConfigs instead of replaying it", async () => {
    // The D1 decision: a record written before the writers stopped storing
    // credentials still has them, so the READ side has to drop them too.
    state.queued = withBlob({
      task: "t",
      provider: "claude",
      providerConfigs: { claude: { apiKey: "sk-LEAKED-FROM-REDIS" } },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(1);
    expect(JSON.stringify(probes.startRun)).not.toContain("sk-LEAKED-FROM-REDIS");
    expect((probes.startRun[0]!["body"] as Record<string, unknown>)["providerConfigs"]).toBeUndefined();
  });

  it("keeps the provider SELECTION, which is not credential material", async () => {
    state.queued = withBlob({
      task: "t",
      provider: "claude",
      providerOrder: ["claude", "codex"],
      providerConfigs: { claude: { apiKey: "sk-LEAKED-FROM-REDIS" } },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["provider"]).toBe("claude");
    expect(body["providerOrder"]).toEqual(["claude", "codex"]);
  });

  it("asks the run layer to re-resolve credentials for the record's own user", async () => {
    // Without this the run layer falls back to AGENT-scoped resolution, which is
    // not what the twin writer resolved (resolveProvidersForDispatch, user
    // ladder) — so the drained turn could run on different credentials.
    state.queued = withBlob({ task: "t", provider: "claude" });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun[0]!["resolveProvidersForUserId"]).toBe("u-queue");
  });

  it("refuses a record carrying a field the contract does not know", async () => {
    // Fails CLOSED: a writer that starts stashing something new gets a loud
    // refusal rather than a run that silently lost it.
    state.queued = withBlob({ task: "t", somethingNobodyVouchedFor: true });
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });

  it("asks for AGENT-scoped resolution on a channel record, matching its writer", async () => {
    // The channel writer resolved with resolveAgentProviderConfigs, which is
    // the run layer's own default. Opting into subject-scoped resolution here
    // would run the drained turn on the person's credentials instead of the
    // agent's. The twin is told apart by twinUserScopeId — a record field, not
    // the blob's shape.
    state.queued = { ...withBlob({ task: "t", provider: "claude" }), twinUserScopeId: undefined };
    await drainNextQueued("conv-q", "digital-twin", "tok", "u-queue");
    expect(probes.startRun).toHaveLength(1);
    expect(probes.startRun[0]!["resolveProvidersForUserId"]).toBeUndefined();
  });
});

describe("a messaging-channel record drains through the boundary too", () => {
  const channelRecord = (over: Record<string, unknown> = {}) => ({
    conversationId: "conv-q",
    agentSlug: "digital-twin",
    userId: "u-queue",
    orgId: "org-1",
    eventType: "DIRECT_MESSAGE",
    // No twinUserScopeId: this is the channel writer's shape.
    dispatchPayload: {
      task: "hi",
      triggerSource: "whatsapp-cloud",
      channelDelivery: { channel: "whatsapp-cloud", chatId: "chat-1", connectedSurfaceId: "acc-1" },
      agentConfig: { channel: "whatsapp-cloud" },
      progressUrl: "http://claw.invalid/progress",
    },
    sessionContext: {
      agentSlug: "digital-twin",
      agentOrgId: "org-1",
      channelDelivery: { channel: "whatsapp-cloud", chatId: "chat-1", connectedSurfaceId: "acc-1" },
    },
    ...over,
  });

  it("goes through the boundary rather than calling runFor", async () => {
    state.queued = channelRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok");
    expect(probes.runFor).toHaveLength(0);
    expect(probes.startRun).toHaveLength(1);
  });

  it("keeps the delivery target, without which the reply goes nowhere", async () => {
    state.queued = channelRecord();
    await drainNextQueued("conv-q", "digital-twin", "tok");
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["channelDelivery"]).toMatchObject({ channel: "whatsapp-cloud", chatId: "chat-1" });
    expect(body["triggerSource"]).toBe("whatsapp-cloud");
  });

  it("refuses a record naming slack, which is another surface's delivery", async () => {
    // The grant is bounded to the messaging channels by VALUE. "slack" would
    // make start-run forward slackDelivery instead.
    state.queued = channelRecord({
      dispatchPayload: { task: "hi", triggerSource: "slack", progressUrl: "http://claw.invalid/progress" },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });

  it("refuses a record naming an automation trigger source", async () => {
    state.queued = channelRecord({
      dispatchPayload: { task: "hi", triggerSource: "automation", progressUrl: "http://claw.invalid/progress" },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
  });

  it("a record whose eventType has no provenance starts NOTHING", async () => {
    // Terminal on purpose. This used to fall back to runFor, which dispatched
    // with no actor at all — so a record we could not vouch for got LEAST
    // PRIVILEGE but skipped the body check entirely. Worse than refusing.
    state.queued = channelRecord({ eventType: "invented_by_nobody" });
    await drainNextQueued("conv-q", "digital-twin", "tok");
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    expect(probes.releasedSlots.length).toBeGreaterThan(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });

  it("never reaches runFor on any refusal, so there is no door around the boundary", async () => {
    for (const bad of [
      { eventType: "invented_by_nobody" },
      { dispatchPayload: { task: "t", triggerSource: "slack" } },
      { dispatchPayload: { task: "t", somethingNobodyVouchedFor: 1 } },
      { userId: undefined },
      { orgId: undefined },
    ]) {
      probes.startRun.length = 0;
      probes.runFor.length = 0;
      state.queued = channelRecord(bad);
      await drainNextQueued("conv-q", "digital-twin", "tok");
      expect(probes.runFor).toHaveLength(0);
    }
  });

  it("stores and replays no credential, same as the twin half", async () => {
    state.queued = channelRecord({
      dispatchPayload: {
        task: "hi",
        triggerSource: "whatsapp-cloud",
        provider: "claude",
        providerConfigs: { claude: { apiKey: "sk-LEAKED-FROM-REDIS" } },
      },
    });
    await drainNextQueued("conv-q", "digital-twin", "tok");
    expect(JSON.stringify(probes.startRun)).not.toContain("sk-LEAKED-FROM-REDIS");
    expect(probes.startRun).toHaveLength(1);
    expect((probes.startRun[0]!["body"] as Record<string, unknown>)["provider"]).toBe("claude");
  });
});

describe("the conversation-mode drain goes through the shared boundary", () => {
  const thinRecord = (over: Record<string, unknown> = {}) => ({
    conversationId: "conv-t",
    agentSlug: "digital-twin",
    userId: "u-queue",
    orgId: "org-1",
    workspaceId: "ws-1",
    task: "do the thin thing",
    // Required on every real record (QueuedMessage.eventType is not optional)
    // and now load-bearing: the drain replays only an allowlisted value.
    eventType: "APP_MENTIONED",
    ...over,
  });

  const drain = async (over: Record<string, unknown> = {}) => {
    // No dispatchPayload/sessionContext => redispatchQueuedMessage, which
    // rebuilds the payload instead of replaying a blob.
    state.queued = thinRecord(over);
    await drainNextQueued("conv-t", "digital-twin", "tok");
  };

  it("dispatches via dispatchSpacesRun, not the direct runFor call", async () => {
    await drain();
    expect(probes.startRun).toHaveLength(1);
    expect(probes.runFor).toHaveLength(0);
  });

  it("carries a sealed queueDrain actor built from the record's own fields", async () => {
    await drain();
    expect(probes.startRun[0]!["actor"]).toMatchObject({
      kind: "queueDrain",
      userId: "u-queue",
      orgId: "org-1",
      agentSlug: "digital-twin",
      eventType: "APP_MENTIONED",
    });
  });

  it("acts for the record's user, in the resolved org", async () => {
    await drain();
    expect(probes.startRun[0]).toMatchObject({
      authenticatedUserId: "u-queue",
      headerOrgId: "org-1",
    });
  });

  it("sends no userId or orgId in the body", async () => {
    await drain();
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("keeps every non-identity field the replay depends on", async () => {
    await drain({
      context: "carried context",
      experiment: { id: "x-1", epoch: 2, deadlineAt: "2026-01-01T00:00:00Z" },
      recordingRefs: [{ attachmentId: "abcdefgh", fileName: "v.mp4", mimeType: "video/mp4", fileSize: 10 }],
      alreadyPersisted: true,
    });
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body).toMatchObject({
      task: "do the thin thing",
      conversationId: "conv-t",
      agentSlug: "digital-twin",
      eventType: "APP_MENTIONED",
      context: "carried context",
      callbackUrl: "http://claw.invalid/claw/api/v1/webhook/result",
      progressUrl: "http://claw.invalid/claw/api/v1/webhook/progress",
      __skipUserMessagePersist: true,
    });
    // recordingRefs is a PRIVILEGED field; it reaching the run layer is the
    // proof the grant covers it rather than the boundary dropping the refs.
    expect(body["recordingRefs"]).toHaveLength(1);
    expect(body["experiment"]).toMatchObject({ id: "x-1", epoch: 2 });
    expect(typeof body["traceId"]).toBe("string");
  });

  it("is still an internal run, as the direct call was", async () => {
    await drain();
    expect(probes.startRun[0]!["isInternalRun"]).toBe(true);
  });

  it("registers the drained session so the turn stays continuous", async () => {
    await drain();
    expect(probes.startRun).toHaveLength(1);
    // The slot is kept (a run became active) rather than released.
    expect(probes.droppedNotices).toHaveLength(0);
  });
});

describe("the drain replays only event types it has provenance for", () => {
  const record = (eventType: unknown) => ({
    conversationId: "conv-e",
    agentSlug: "digital-twin",
    userId: "u-queue",
    orgId: "org-1",
    task: "t",
    eventType,
  });

  it.each(["APP_MENTIONED", "DIRECT_MESSAGE", "USER_MENTIONED", "automation", "scheduled_job"])(
    "replays %s",
    async (eventType) => {
      state.queued = record(eventType);
      await drainNextQueued("conv-e", "digital-twin", "tok");
      expect(probes.startRun).toHaveLength(1);
      expect((probes.startRun[0]!["body"] as Record<string, unknown>)["eventType"]).toBe(eventType);
    },
  );

  it.each([
    ["an event type no writer produces", "daily_brief"],
    ["a value from nowhere", "ARBITRARY"],
    ["an empty string", ""],
    ["a non-string", 42],
    ["nothing at all", undefined],
  ])("refuses %s, and starts nothing", async (_label, eventType) => {
    state.queued = record(eventType);
    await drainNextQueued("conv-e", "digital-twin", "tok");
    // Fail closed: no actor, and NOT an actorless dispatch around the boundary.
    expect(probes.startRun).toHaveLength(0);
    expect(probes.runFor).toHaveLength(0);
    // The queue's own failure path still runs, so the slot comes back.
    expect(probes.releasedSlots.length).toBeGreaterThan(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });
});

describe("a drain refused by the boundary is not retried around it", () => {
  it("starts no second run and hands the slot back", async () => {
    state.startRunRefusal = { ok: false, status: 403, error: "subject mismatch" };
    state.queued = {
      conversationId: "conv-r",
      agentSlug: "digital-twin",
      userId: "u-queue",
      orgId: "org-1",
      task: "t",
      eventType: "APP_MENTIONED",
    };
    await drainNextQueued("conv-r", "digital-twin", "tok");
    // Reached the boundary once, was refused, and stopped there.
    expect(probes.startRun).toHaveLength(1);
    expect(probes.runFor).toHaveLength(0);
    expect(probes.releasedSlots.length).toBeGreaterThan(0);
    expect(probes.droppedNotices.length).toBeGreaterThan(0);
  });
});

// GAP: the thin drain's "no org to attribute the run to" refusal still has no
// behavioural test. The org ladder throws before the actor is minted, so the
// minter's own orgId check is unreachable defence-in-depth; covering the ladder
// needs its session -> agentRun -> agent chain driven deliberately.

/**
 * The WRITER half of step 8. The reader strips nested identity unconditionally,
 * so a reader-only test would pass even if the writer kept copying it — these
 * assert what is actually written onto the queue.
 */
describe("a queue record is written without a second copy of identity", () => {
  it("stores no identity field inside the twin's replayed payload", async () => {
    state.slotToken = null; // conversation busy => enqueue instead of dispatch
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    expect(probes.enqueued).toHaveLength(1);
    const rec = probes.enqueued[0]!;
    const blob = rec["dispatchPayload"] as Record<string, unknown>;
    expect(blob).toBeDefined();
    for (const f of ["userId", "orgId", "workspaceId", "userName", "userEmail", "senderId", "spacesUserId"]) {
      expect(blob[f]).toBeUndefined();
    }
  });

  it("keeps the record's own top-level identity, which is the authority", async () => {
    state.slotToken = null;
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    const rec = probes.enqueued[0]!;
    expect(rec["userId"]).toBe("u-mentioned");
    expect(typeof rec["orgId"]).toBe("string");
  });

  it("stores no decrypted provider credential — the D1 decision", async () => {
    // The live dispatch resolves real credentials; the RECORD must not keep
    // them. The queue list has no TTL, so a stored credential would sit in
    // Redis for as long as the list lives.
    state.slotToken = null;
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    const rec = probes.enqueued[0]!;
    const blob = rec["dispatchPayload"] as Record<string, unknown>;
    expect(blob["providerConfigs"]).toBeUndefined();
    expect(JSON.stringify(rec)).not.toContain("sk-RESOLVED-AT-DISPATCH");
  });

  it("keeps the provider SELECTION on the record, so the drain re-resolves the same one", async () => {
    state.slotToken = null;
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    const blob = probes.enqueued[0]!["dispatchPayload"] as Record<string, unknown>;
    expect(blob["provider"]).toBe("claude");
  });

  it("stores no agent skills, which the run layer loads from the agent itself", async () => {
    state.slotToken = null;
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    const blob = probes.enqueued[0]!["dispatchPayload"] as Record<string, unknown>;
    expect(blob["skills"]).toBeUndefined();
  });

  it("still stores everything the replay legitimately needs", async () => {
    // The strip must remove identity and nothing else — a replay that lost its
    // task or callback would fail on drain instead of running.
    state.slotToken = null;
    await deliver(mentionEvent("USER_MENTIONED", { mentionedUserIds: ["spaces-mentioned"] }));
    const blob = probes.enqueued[0]!["dispatchPayload"] as Record<string, unknown>;
    expect(blob["task"]).toBeTruthy();
    expect(blob["agentSlug"]).toBeTruthy();
    expect(blob["callbackUrl"]).toBeTruthy();
    expect(probes.enqueued[0]!["sessionContext"]).toBeDefined();
  });
});
