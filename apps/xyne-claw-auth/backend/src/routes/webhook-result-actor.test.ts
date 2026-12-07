/**
 * Work triggered by a finished run acts for the owner on that run's row.
 *
 * The result callback is bound to its session by the result token, so the
 * AgentRun row is what proves who a follow-on run acts for. When that cannot be
 * established the run still goes, with least privilege — the same thing it did
 * before any of this existed, because the ownership backstop only engages for a
 * verified actor.
 *
 * Mock preamble mirrors webhook-unsigned-s2s.security.test.ts, which already
 * imports the real webhook module this way.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const findRun = vi.hoisted(() => vi.fn());
vi.mock("../repositories/agentRunRepository.js", () => ({
  agentRunRepository: { findBySessionId: (...a: unknown[]) => findRun(...a) },
  clawMetricsFields: [],
}));
const S2S_KEY = vi.hoisted(() => "test-s2s-key");

vi.mock("../config.js", () => ({
  CONFIG: {
    xyneClawS2sKey: S2S_KEY,
    internalUrl: "http://claw.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    clawSseTransport: false,
    spacesDelegationPublicKeys: {},
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "test-trace-id",
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      // verifySpacesSignature agent lookups: a resolvable agent WITH a stored
      // (3-part GCM) secret, so verification reaches the signature-header
      // check instead of failing earlier on no_stored_secret.
      findFirst: vi.fn(async () => ({ id: "agent-1", signingSecret: "aa:bb:cc" })),
      findMany: vi.fn(async () => [{ id: "agent-1", signingSecret: "aa:bb:cc", orgId: "org-1" }]),
    },
  },
}));

vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    // On the vulnerable code the /app route's post-bypass dispatch misses
    // here (404) — proving the request got PAST signature verification.
    findBySpacesAppId: vi.fn(async () => null),
    findBySlug: vi.fn(async () => null),
    findByAppUserId: vi.fn(async () => null),
    findBySlugWithRelations: vi.fn(async () => null),
  },
  userRepository: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) },
  userAgentConfigRepository: {},
  agentShareRepository: {},
  agentRunRepository: {},
  chatMessageRepository: {},
  agentChainWorkflowRepository: {},
  activeGoalRepository: {},
  experimentRepository: {},
  agentRequestRepository: {},
}));

vi.mock("../crypto.js", () => ({
  decrypt: vi.fn(() => "plaintext-test-secret"),
  encrypt: vi.fn(() => "aa:bb:cc"),
}));

vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => {
      throw new Error("no redis in test");
    },
  },
}));

vi.mock("../lib/users-jit.js", () => ({
  orgIdForSpacesUser: vi.fn(async () => null),
  ensureUserExists: vi.fn(async () => null),
}));

// servers.ts value-imports `Prisma` from @prisma/client (enum namespace),
// which requires the generated client; neither of its exports used by
// webhook.ts is exercised by these tests, so stub the module.
vi.mock("./servers.js", () => ({
  isVisibleToUser: vi.fn(() => true),
  parseConnectorMeta: vi.fn(() => ({})),
}));

vi.mock("./tools.js", () => ({
  buildAvailableToolsCatalog: vi.fn(() => ({})),
}));

// Several modules in webhook.ts's import graph (agent-widget-binding,
// spaces-db, goalRelooper, …) value-import from "@prisma/client", which
// requires the generated client; these tests never exercise those paths,
// so stub the package. Prisma.JsonNull and PrismaClient are the only
// runtime values the graph touches at module scope.
vi.mock("@prisma/client", () => ({
  Prisma: { JsonNull: Symbol("JsonNull") },
  PrismaClient: class MockPrismaClient {},
}));

// storageService instantiates a GCS client at module scope (needs a real
// bucket config); webhook.ts's graph only pulls it in transitively and these
// tests never touch storage.
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/signed"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));


const { resultCallbackActor } = await import("./webhook.js");
const { isVerifiedActor, capabilitiesFor, LEAST_PRIVILEGE } = await import("../lib/run-actor.js");

beforeEach(() => findRun.mockReset());

describe("resultCallbackActor", () => {
  it("seals an actor from the finishing run's row", async () => {
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const actor = await resultCallbackActor("s-1", "continuation");
    expect(actor).toBeDefined();
    expect(isVerifiedActor(actor)).toBe(true);
    expect(actor).toMatchObject({ kind: "continuation", userId: "u-1", orgId: "org-1" });
  });

  it("an agentTrigger does NOT skip the ownership backstop", async () => {
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const actor = await resultCallbackActor("s-1", "agentTrigger");
    expect(capabilitiesFor(actor).skipOwnershipBackstop).toBe(false);
  });

  it("a continuation does skip it, as the original run already passed", async () => {
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const actor = await resultCallbackActor("s-1", "continuation");
    expect(capabilitiesFor(actor).skipOwnershipBackstop).toBe(true);
  });

  // The lookup-throws case lives in run-actor.test.ts, where actorFromResultCallback
  // is exercised directly: a rejected repository promise inside this file's mock
  // preamble escapes vitest's handler rather than reaching the resolver's catch.
  it("falls back to least privilege however the row is unavailable", async () => {
    const cases: Array<[string, () => void]> = [
      ["the row is missing", () => findRun.mockResolvedValue(null)],
      ["the row has no owner", () => findRun.mockResolvedValue({ userId: "", orgId: "", agentSlug: "a" })],
    ];
    for (const [, setup] of cases) {
      findRun.mockReset();
      setup();
      const actor = await resultCallbackActor("s-1", "continuation");
      expect(actor).toBeUndefined();
      // Undefined is what the run layer reads as least privilege.
      expect(capabilitiesFor(actor)).toBe(LEAST_PRIVILEGE);
    }
  });

  it("never invents an identity on the fallback path", async () => {
    findRun.mockResolvedValue(null);
    expect(await resultCallbackActor("s-1", "agentTrigger")).toBeUndefined();
  });
});
