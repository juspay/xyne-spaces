import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ store: new Map<string, string>(), run: null as Record<string, unknown> | null }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: async () => m.run }, agent: { findUnique: async () => ({ id: "a", spacesAppId: "app", spacesAppUserId: "bot" }) } } }));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: async (k: string) => m.store.get(k) ?? null, set: async (k: string, v: string) => void m.store.set(k, v) }) },
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: async () => null }));
vi.mock("./data-plane.js", () => ({ runInputMarkers: async () => undefined }));

const { getSession, getSessionByConv, resolveSessionContext, setSession } = await import("./session-context.js");
type Ctx = Parameters<typeof setSession>[1];
const ctxOf = (senderId: string, more: Partial<Ctx> = {}) =>
  ({ mentionedUserId: "bot", senderId, senderName: senderId, channelId: "ch", channelName: "ch", conversationId: "conv", task: "", agentSlug: "helper", responseMode: "conversation", bot: { clawAgentId: "a", workspaceId: "w" }, spacesAppId: "app", spacesAppUserId: "bot", ...more }) as Ctx;

beforeEach(async () => {
  m.store.clear();
  // The first person's run, which has ended: the conversation's latest context is theirs.
  await setSession("run-a", ctxOf("a"));
});

const rowOf = (userId: string, agentSlug = "helper") => ({ userId, orgId: "org", agentSlug, conversationId: "conv", channelId: "ch", workspaceId: "w", task: "" });

it("a run without a context of its own gets one from its row, never another person's", async () => {
  m.run = rowOf("b");
  expect(await resolveSessionContext("run-b", "conv", "helper")).toMatchObject({ senderId: "b", targetUserId: "b", conversationId: "conv", agentId: "a" });
  expect((await getSession("run-b"))?.senderId).toBe("b");
  // The conversation's latest is still the first person's.
  expect((await getSessionByConv("conv", "helper"))?.senderId).toBe("a");
});

it("a run that has no row yet gets none", async () => {
  m.run = null;
  expect(await resolveSessionContext("run-b", "conv", "helper")).toBeNull();
  expect(await getSession("run-b")).toBeNull();
});

it("a twin's run gets none from its row, which would post for all to see", async () => {
  await setSession("twin-a", ctxOf("x", { mentionedUserId: "a", agentSlug: "digital-twin", responseMode: "approval" }));
  m.store.set([...m.store.keys()].find((k) => k.includes("session-by-conv") && k.includes("digital-twin"))!.replace(/:a$/, ""), JSON.stringify(ctxOf("x", { mentionedUserId: "a", agentSlug: "digital-twin", responseMode: "approval" })));
  m.run = rowOf("b", "digital-twin");
  expect(await resolveSessionContext("twin-b", "conv", "digital-twin")).toBeNull();
});

it("the same person's next run goes on with the conversation's", async () => {
  m.run = rowOf("a");
  expect((await resolveSessionContext("run-a2", "conv", "helper"))?.senderId).toBe("a");
  expect((await getSession("run-a2"))?.mentionedUserId).toBe("bot");
});
