import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A mention's gate event from the webhook's call to the stored row: the principal code, the gate and
// the event service are real; only the database, the network and the data plane are stand-ins.

const m = vi.hoisted(() => ({ create: vi.fn(), findUser: vi.fn(), sealHeldJson: vi.fn(), warn: vi.fn() }));

vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: m.findUser },
    userSurfaceIdentity: { findFirst: async () => null, findMany: async () => [] },
    twinBehaviorSignal: { groupBy: async () => [], findMany: async () => [], upsert: async () => ({}) },
    digitalTwinPipelineEvent: { create: m.create },
  },
}));
vi.mock("../lib/data-plane.js", async (orig) => ({ ...(await orig<typeof import("../lib/data-plane.js")>()), sealHeldJson: m.sealHeldJson }));
vi.mock("../lib/internal-call.js", () => ({ serviceCallsConfigured: () => true, runtimeAuthHeaders: () => ({}) }));
vi.mock("../lib/safe-fetch.js", async (orig) => ({
  ...(await orig<typeof import("../lib/safe-fetch.js")>()),
  internalFetch: async () => new Response(JSON.stringify({ respond: true, confidence: 0.9, reason: "asks the owner", source: "llm" })),
}));
vi.mock("xyne-claw-shared", async (orig) => ({ ...(await orig<typeof import("xyne-claw-shared")>()), getMemoryProvider: () => ({ recall: async () => [] }) }));
vi.mock("xyne-claw-shared/mcp/spaces-api/messages", () => ({ listClawMessages: async () => [] }));
vi.mock("./userMemoryFetcher.js", () => ({ resolveAuthForUser: async () => null }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn() }));
vi.mock("../repositories/index.js", () => ({ userRepository: {} }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ warn: m.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));

const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { userPrincipal } = await import("../acl/identity.js");
const { twinGateAllowsDispatch } = await import("./twinMentionIntake.js");

const MARKER = `⟦ref:r_${"a".repeat(24)}⟧`;
const log = { info: vi.fn() } as never;
const mention = {
  conversationId: "conv-1",
  messageId: "msg-1",
  content: "lunch at noon?",
  cleanContent: "lunch at noon?",
  createdAt: "2026-01-02T03:04:05.000Z",
  userId: "sender",
  channelId: "chan-1",
};
const orgs = (of: Record<string, string>) =>
  m.findUser.mockImplementation(async ({ where }: { where: { id: string } }) => (of[where.id] ? { id: where.id, orgId: of[where.id] } : null));
const asSender = async () => runAs(await userPrincipal("sender", undefined), () => twinGateAllowsDispatch("owner", mention, log));

let release: () => void;
let writtenBy: unknown;
beforeEach(() => {
  vi.clearAllMocks();
  const held = new Promise<void>((resolve) => (release = resolve));
  // Sealing takes longer than the gate: the row is written after the caller has its answer.
  m.sealHeldJson.mockImplementation(async () => {
    await held;
    return { sealedJson: MARKER };
  });
  m.create.mockImplementation(async () => {
    writtenBy = currentPrincipal();
    return { id: "evt1" };
  });
});
afterEach(() => release());

it("a mention's gate event is sealed for and stored as the mentioned person, after the sender's call has returned", async () => {
  orgs({ owner: "org-owner", sender: "org-sender" });
  expect(await asSender()).toBe(true);
  expect(m.create).not.toHaveBeenCalled();

  release();
  await vi.waitFor(() => expect(m.create).toHaveBeenCalledTimes(1));
  const owner = { orgId: "org-owner", userId: "owner", conversationId: "twin-memory" };
  expect(m.sealHeldJson.mock.calls.map((c) => c[0])).toEqual([owner, owner]);
  expect(m.create.mock.calls[0]![0].data).toMatchObject({
    userId: "owner",
    records: { sealedJson: MARKER },
    trace: { kind: "gate", respond: true, sealedJson: MARKER },
  });
  expect(writtenBy).toMatchObject({ kind: "user", userId: "owner", orgId: "org-owner" });
});

it("a mentioned person without an active org has the event stored without its texts, and logged", async () => {
  orgs({ sender: "org-sender" });
  await asSender();
  await vi.waitFor(() => expect(m.create).toHaveBeenCalledTimes(1));
  expect(m.sealHeldJson).not.toHaveBeenCalled();
  expect(m.create.mock.calls[0]![0].data.records).toBeUndefined();
  expect(m.warn).toHaveBeenCalledWith(expect.stringContaining("trace not stored"), expect.anything());
});
