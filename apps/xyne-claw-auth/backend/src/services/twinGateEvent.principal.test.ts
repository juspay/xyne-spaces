import { beforeEach, expect, it, vi } from "vitest";

// A mention's gate event from the webhook's call to the stored row: the principal code, the gate and
// the event service are real; only the database and the data plane are stand-ins.

const m = vi.hoisted(() => ({ create: vi.fn(), findUser: vi.fn(), askTwinGate: vi.fn(), warn: vi.fn() }));

vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: m.findUser },
    userSurfaceIdentity: { findFirst: async () => null, findMany: async () => [] },
    twinBehaviorSignal: { groupBy: async () => [], findMany: async () => [], upsert: async () => ({}) },
    digitalTwinPipelineEvent: { create: m.create },
  },
}));
vi.mock("../lib/data-plane.js", async (orig) => ({ ...(await orig<typeof import("../lib/data-plane.js")>()), askTwinGate: m.askTwinGate }));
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

const marker = (c: string) => `⟦ref:r_${c.repeat(24)}⟧`;
const DECIDED = { respond: true, confidence: 0.9, reason: marker("a"), preview: marker("b"), records: marker("c"), trace: marker("d") };
const log = { info: vi.fn() } as never;
const mention = {
  conversationId: "conv-1",
  messageId: "msg-1",
  clawTwinMention: { content: "sealed", note: "signed" },
  createdAt: "2026-01-02T03:04:05.000Z",
  userId: "sender",
  channelId: "chan-1",
};
const orgs = (of: Record<string, string>) =>
  m.findUser.mockImplementation(async ({ where }: { where: { id: string } }) => (of[where.id] ? { id: where.id, orgId: of[where.id] } : null));
const asSender = async () => runAs(await userPrincipal("sender", undefined), () => twinGateAllowsDispatch("owner", mention, log));

let writtenBy: unknown;
beforeEach(() => {
  vi.clearAllMocks();
  m.askTwinGate.mockResolvedValue(DECIDED);
  m.create.mockImplementation(async () => {
    writtenBy = currentPrincipal();
    return { id: "evt1" };
  });
});

it("a mention's gate is asked for, and its event stored as, the mentioned person", async () => {
  orgs({ owner: "org-owner", sender: "org-sender" });
  expect(await asSender()).toBe(true);
  await vi.waitFor(() => expect(m.create).toHaveBeenCalledTimes(1));
  expect(m.askTwinGate.mock.calls.map((c) => c.slice(0, 2))).toEqual([
    [{ orgId: "org-owner", userId: "owner", conversationId: "twin-memory" }, mention.clawTwinMention],
  ]);
  expect(m.create.mock.calls[0]![0].data).toMatchObject({
    userId: "owner",
    records: { sealedJson: DECIDED.records },
    trace: { kind: "gate", respond: true, sealedJson: DECIDED.trace },
  });
  expect(writtenBy).toMatchObject({ kind: "user", userId: "owner", orgId: "org-owner" });
});

it("a mentioned person without an active org has the event stored without its texts, and logged", async () => {
  orgs({ sender: "org-sender" });
  expect(await asSender()).toBe(false);
  await vi.waitFor(() => expect(m.create).toHaveBeenCalledTimes(1));
  expect(m.askTwinGate).not.toHaveBeenCalled();
  expect(m.create.mock.calls[0]![0].data.records).toBeUndefined();
  expect(m.warn).toHaveBeenCalledWith(expect.stringContaining("trace not stored"), expect.anything());
});
