/**
 * The real event route (webhook.ts POST /webhook/app/:appId): a run someone's message starts uses
 * Spaces with the sender's access, whether it starts at once, waits behind another run or for their approval.
 */
import { randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  slotFree: true,
  queued: [] as Array<Record<string, unknown>>,
  started: [] as Array<{ body: Record<string, unknown> }>,
  startAnswer: null as null | { ok: false; status: number; error: string },
  device: null as null | { provider: string; device: { id: string } },
  onDevice: [] as Array<Record<string, unknown>>,
}));
/** A repository with nothing saved: its lists are empty and its lookups find nothing. */
const noRows = vi.hoisted(() => new Proxy({}, { get: (_t, name) => async () => (/^(list|findMany|findAll)/.test(String(name)) ? [] : null) }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.internal",
    frontendUrl: "https://auth.example.internal/",
    encryptionKey: randomBytes(16).toString("hex"),
    sessionSigningKey: randomBytes(32).toString("hex"),
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 0,
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.redis.get(k) ?? null,
      set: async (k: string, v: string) => (m.redis.set(k, v), "OK"),
      del: async (k: string) => (m.redis.delete(k), 1),
      eval: async () => null,
    }),
  },
}));
// No rows: an agent with nothing configured beyond its row.
vi.mock("../db.js", () => {
  const table = { findUnique: async () => null, findFirst: async () => null, findMany: async () => [], update: async () => ({}), upsert: async () => ({}), create: async () => ({}) };
  return { prisma: new Proxy({}, { get: () => table }) };
});
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
const agentRow = { id: "ag-1", orgId: "org-1", slug: "helper", name: "Helper", enabled: true, config: {}, spacesAppId: "app-1", spacesAppUserId: "bot-1", skills: [] };
vi.mock("../repositories/index.js", async (importOriginal) => ({
  ...Object.fromEntries(Object.keys(await importOriginal<object>()).map((name) => [name, noRows])),
  agentRepository: { findBySlug: vi.fn(async () => agentRow), findBySlugWithRelations: vi.fn(async () => agentRow) },
  userRepository: { findById: vi.fn(async (id: string) => ({ id, digitalTwinEnabled: true, digitalTwinRespondPolicy: "always" })) },
}));
vi.mock("../lib/users-jit.js", () => ({
  orgIdForSpacesUser: vi.fn(async () => null),
  ensureUserExists: vi.fn(async () => null),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
  resolveClawUserIdForSpacesIdentity: vi.fn(async () => "user-b"),
}));
vi.mock("../lib/spaces-event-replay.js", () => ({ claimEventJti: vi.fn(async () => "ok") }));
vi.mock("../lib/spaces-delegation.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  verifySpacesEvent: vi.fn(async () => ({ jti: "j", purpose: "event", spacesUserId: "su-b", workspaceId: "ws-1", appId: "app-1" })),
}));
vi.mock("../acl/identity.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentOfAppIn: vi.fn(async () => agentRow),
  userPrincipal: async (userId: string) => ({ kind: "user", userId, ids: [userId, "su-b"], orgId: "org-1" }),
}));
vi.mock("../lib/spaces-bot.js", () => ({
  botUserIdFor: vi.fn(async () => "bot-1"),
  botBearer: vi.fn(),
  getAgentBotAuth: vi.fn(async () => ({ token: "bot-token", botUserId: "bot-1", workspaceId: "ws-1" })),
  spacesBotUrl: (p: string) => `http://spaces.invalid${p}`,
}));
vi.mock("../lib/agent-provider-config.js", async (importOriginal) => ({ ...(await importOriginal<object>()), resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("../lib/local-harness.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveLocalHarnessTarget: vi.fn(async () => m.device ?? undefined),
  dispatchLocalHarnessRun: vi.fn(async (args: Record<string, unknown>) => (m.onDevice.push(args), { sessionId: args["sessionId"], runId: "device-run" })),
}));
vi.mock("../lib/twin-limiter.js", () => ({ acquireTwinSlot: vi.fn(async () => "slot"), renameTwinSlot: vi.fn(async () => undefined), releaseTwinSlot: vi.fn(async () => undefined) }));
vi.mock("../surfaces/spaces/user-auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveAgentSpacesAuth: vi.fn(async () => ({ agentToken: "agent-token", workspaceId: "ws-1", appId: "app-1" })),
}));
vi.mock("../lib/start-run.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startRun: vi.fn(async (input: { body: Record<string, unknown> }) => (m.started.push(input), m.startAnswer ?? { ok: true, sessionId: String(input.body["sessionId"] ?? "sess-new") })),
}));
vi.mock("../lib/message-queue.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tryAcquireSlot: vi.fn(async () => (m.slotFree ? "slot-1" : null)),
  getSlotOwner: vi.fn(async () => null),
  enqueueMessage: vi.fn(async (msg: Record<string, unknown>) => (m.queued.push(msg), { enqueued: true, position: 1, deduped: false, full: false })),
  releaseSlot: vi.fn(async () => undefined),
  dequeueMessage: vi.fn(async () => null),
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), hasPasskey: vi.fn(async () => true) }));
vi.mock("../lib/queue-notice.js", async (importOriginal) => ({ ...(await importOriginal<object>()), publishQueueNotice: vi.fn(async () => undefined) }));
vi.mock("../surfaces/spaces/post-message.js", async (importOriginal) => ({ ...(await importOriginal<object>()), postAgentMessage: vi.fn(async () => ({ messageId: "m-1" })) }));
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));

const { webhookRouter } = await import("./webhook.js");
const { runClawUserToken, runIsPersonOnly } = await import("../lib/spaces-request-auth.js");

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** An unsigned stand-in: claw-auth only reads a token's claims. */
const token = `${b64({ alg: "HS256" })}.${b64({ sub: "su-b", workspaceId: "ws-1" })}.sig`;

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
/** Deliver an event through the route, except the sender's conversation check (webhook-acl.test.ts). */
async function deliver(eventType: string, clawUserToken?: string, more: Record<string, unknown> = {}): Promise<void> {
  const route = (webhookRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: Handle }> } }> }).stack.find((l) => l.route?.path === "/app/:appId")!.route!;
  const handles = route.stack.map((l) => l.handle).filter((h) => h.name !== "senderWritesConversation");
  const req = {
    method: "POST", url: "/app/app-1", params: { appId: "app-1" }, query: {}, headers: {},
    body: { eventType, payload: { userId: "su-b", workspaceId: "ws-1", messageId: "msg-1", conversationId: "cthread100000000000000000", channelId: "chan", cleanContent: "Sent a message", ...more, ...(clawUserToken ? { clawUserToken } : {}) } },
  } as unknown as Request;
  const res = { locals: {}, statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
  const step = async (i: number): Promise<void> => {
    let next: Promise<void> | undefined;
    await handles[i]!(req, res as unknown as Response, ((err?: unknown) => { if (err) throw err; next = step(i + 1); }) as NextFunction);
    await next;
  };
  await step(0);
  expect(res.statusCode).toBe(200);
}

beforeEach(() => {
  Object.assign(m, { redis: new Map(), slotFree: true, queued: [], started: [], startAnswer: null, device: null, onDevice: [] });
});

describe.each(["DIRECT_MESSAGE", "APP_MENTIONED"])("a person's %s", (eventType) => {
  it("starts a run that uses Spaces with their access", async () => {
    await deliver(eventType, token);
    await vi.waitFor(() => expect(m.started).toHaveLength(1));
    const runId = String(m.started[0]!.body["sessionId"]);
    expect(await runClawUserToken(runId, "su-b", "ws-1")).toBe(token);
    expect(await runIsPersonOnly(runId)).toBe(true);
    expect(JSON.stringify(m.started)).not.toContain(token);
  });

  it("keeps their access for when it has waited, by name: the token isn't in the queue", async () => {
    m.slotFree = false;
    await deliver(eventType, token);
    await vi.waitFor(() => expect(m.queued).toHaveLength(1));
    const personFrom = String(m.queued[0]!["personFrom"]);
    expect(await runClawUserToken(personFrom, "su-b", "ws-1")).toBe(token);
    expect(await runIsPersonOnly(personFrom)).toBe(true);
    expect(JSON.stringify(m.queued)).not.toContain(token);
    expect(m.started).toEqual([]);
  });

  it("keeps their access for when they have approved it, by name: the token isn't in the kept message", async () => {
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await deliver(eventType, token);
    const kept = () => [...m.redis].find(([k]) => k.startsWith("approval-retry:"))?.[1];
    await vi.waitFor(() => expect(kept()).toBeDefined());
    const { personFrom } = (JSON.parse(kept()!) as { retry: { personFrom: string } }).retry;
    expect(await runClawUserToken(personFrom, "su-b", "ws-1")).toBe(token);
    expect(await runIsPersonOnly(personFrom)).toBe(true);
    expect(kept()).not.toContain(token);
  });
});

describe("a message without its sender's token", () => {
  it("as a direct message is still the person's run", async () => {
    await deliver("DIRECT_MESSAGE");
    await vi.waitFor(() => expect(m.started).toHaveLength(1));
    expect(await runIsPersonOnly(String(m.started[0]!.body["sessionId"]))).toBe(true);
  });

  it("as a mention, which another agent may have written, doesn't get what the agent's bot can see either", async () => {
    await deliver("APP_MENTIONED");
    await vi.waitFor(() => expect(m.started).toHaveLength(1));
    const runId = String(m.started[0]!.body["sessionId"]);
    expect(await runIsPersonOnly(runId)).toBe(true);
    expect(await runClawUserToken(runId, "su-b", "ws-1")).toBeUndefined();
  });
});

it("a mention that runs on the person's own device keeps their access for when it goes on here", async () => {
  m.device = { provider: "claude-code", device: { id: "laptop" } };
  await deliver("APP_MENTIONED", token);
  await vi.waitFor(() => expect(m.onDevice).toHaveLength(1));
  const runId = String(m.onDevice[0]!["sessionId"]);
  expect(await runClawUserToken(runId, "su-b", "ws-1")).toBe(token);
  expect(await runIsPersonOnly(runId)).toBe(true);
  expect(m.started).toEqual([]);
});

it("a twin, whose person didn't ask, reads only what is public", async () => {
  agentRow.slug = "digital-twin";
  await deliver("USER_MENTIONED", token, { mentionedUserIds: ["su-twin"] });
  agentRow.slug = "helper";
  await vi.waitFor(() => expect(m.started).toHaveLength(1));
  const runId = String(m.started[0]!.body["sessionId"]);
  expect(await runIsPersonOnly(runId)).toBe(true);
  expect(await runClawUserToken(runId, "su-b", "ws-1")).toBeUndefined();
});
