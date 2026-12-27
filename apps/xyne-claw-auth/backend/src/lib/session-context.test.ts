import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ store: new Map<string, string>(), run: null as { userId: string } | null }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: async () => m.run } } }));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: async (k: string) => m.store.get(k) ?? null, set: async (k: string, v: string) => void m.store.set(k, v) }) },
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: async () => null }));
vi.mock("./data-plane.js", () => ({ runInputMarkers: async () => undefined }));

const { getSession, resolveSessionContext, setSession } = await import("./session-context.js");
type Ctx = Parameters<typeof setSession>[1];
const ctxOf = (senderId: string, more: Partial<Ctx> = {}) =>
  ({ mentionedUserId: "bot", senderId, senderName: senderId, channelId: "ch", channelName: "ch", conversationId: "conv", task: "", agentSlug: "helper", responseMode: "conversation", bot: { clawAgentId: "a", workspaceId: "w" }, spacesAppId: "app", spacesAppUserId: "bot", ...more }) as Ctx;

beforeEach(async () => {
  m.store.clear();
  // The first person's run, which has ended: the conversation's latest context is theirs.
  await setSession("run-a", ctxOf("a"));
});

it("a run without a context of its own never gets another person's", async () => {
  m.run = { userId: "b" };
  expect(await resolveSessionContext("run-b", "conv", "helper")).toBeNull();
  expect(await getSession("run-b")).toBeNull();
});

it("the same person's next run goes on with the conversation's", async () => {
  m.run = { userId: "a" };
  expect((await resolveSessionContext("run-a2", "conv", "helper"))?.senderId).toBe("a");
  expect((await getSession("run-a2"))?.senderId).toBe("a");
});
