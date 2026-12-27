import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ store: new Map<string, string>(), run: null as Record<string, unknown> | null }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: async () => m.run }, agent: { findUnique: async () => ({ id: "a", spacesAppId: "app", spacesAppUserId: "bot" }) } } }));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: async (k: string) => m.store.get(k) ?? null, set: async (k: string, v: string, ...how: unknown[]) => (how.includes("NX") && m.store.has(k) ? null : (m.store.set(k, v), "OK")), del: async (k: string) => void m.store.delete(k) }) },
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: async () => null }));
vi.mock("./data-plane.js", () => ({ runInputMarkers: async () => undefined }));

const { answersAsBefore, contextFromRow, contextOwner, deleteSession, getSession, getSessionByConv, keepContext, resolveSessionContext, setSession } = await import("./session-context.js");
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

it("a context from a run's row stays out of the conversation's when it is saved again", async () => {
  m.run = rowOf("b");
  const ctx = (await resolveSessionContext("run-b", "conv", "helper"))!;
  await setSession("run-b", { ...ctx, planMessageId: "card" });
  expect((await getSession("run-b"))?.planMessageId).toBe("card");
  expect((await getSessionByConv("conv", "helper"))?.senderId).toBe("a");
});

it("a context registered in the meantime stays, and is the one used", async () => {
  m.run = rowOf("b");
  const built = (await contextFromRow("run-b"))!;
  await setSession("run-b", ctxOf("b", { senderName: "registered" }));
  expect((await keepContext("run-b", built)).senderName).toBe("registered");
  expect((await getSession("run-b"))?.senderName).toBe("registered");
});

it("a run that has no row yet gets none", async () => {
  m.run = null;
  expect(await resolveSessionContext("run-b", "conv", "helper")).toBeNull();
  expect(await getSession("run-b")).toBeNull();
});

it("a twin's run without a context gets a draft's, for its own person", async () => {
  m.run = rowOf("b", "digital-twin");
  expect(await contextFromRow("twin-b")).toMatchObject({ responseMode: "approval", mentionedUserId: "b", targetUserId: "b" });
});

it("a card saved on a context from the row leaves the run's own in place", async () => {
  m.run = rowOf("b");
  const built = (await resolveSessionContext("run-b", "conv", "helper"))!;
  await setSession("run-b", ctxOf("b", { senderName: "registered" }));
  await setSession("run-b", { ...built, planMessageId: "card" });
  const kept = await getSession("run-b");
  expect(kept).toMatchObject({ senderName: "registered", planMessageId: "card" });
  expect((await getSessionByConv("conv", "helper"))?.planMessageId).toBeUndefined();
  expect(kept).not.toHaveProperty("fromRow");
});

it("ending a run whose context came from its row leaves the conversation's", async () => {
  m.run = rowOf("b");
  await resolveSessionContext("run-b", "conv", "helper");
  await deleteSession("run-b");
  expect(await getSession("run-b")).toBeNull();
  expect((await getSessionByConv("conv", "helper"))?.senderId).toBe("a");
});

it("the same person's next run goes on with the conversation's", async () => {
  m.run = rowOf("a");
  expect((await resolveSessionContext("run-a2", "conv", "helper"))?.senderId).toBe("a");
  expect((await getSession("run-a2"))?.mentionedUserId).toBe("bot");
});

it("whose run a context is: the person it runs for, a twin's own person, else who wrote", () => {
  expect(contextOwner(ctxOf("writer", { targetUserId: "person" }))).toBe("person");
  expect(contextOwner(ctxOf("writer", { mentionedUserId: "twin-owner", responseMode: "approval" }))).toBe("twin-owner");
  expect(contextOwner(ctxOf("writer"))).toBe("writer");
});

it("a run outside a conversation has no context to build, and one inside keeps its workspace", async () => {
  m.run = { ...rowOf("b"), conversationId: null };
  expect(await contextFromRow("run-b")).toBeNull();
  m.run = rowOf("b");
  expect(await contextFromRow("run-b")).toMatchObject({ workspaceId: "w", channelId: "ch" });
});

it("a twin that answered in the conversation does so in the run that goes on for it, and only then", async () => {
  m.run = rowOf("b", "digital-twin");
  await answersAsBefore("next", { agentSlug: "digital-twin", responseMode: "conversation" });
  expect(await getSession("next")).toMatchObject({ responseMode: "conversation", senderId: "b" });
  await answersAsBefore("drafts", { agentSlug: "digital-twin", responseMode: "approval" });
  await answersAsBefore("other", { agentSlug: "helper", responseMode: "conversation" });
  expect(await getSession("drafts")).toBeNull();
  expect(await getSession("other")).toBeNull();
  await answersAsBefore("plans", { agentSlug: "helper", responseMode: "conversation", mode: "plan" });
  expect(await getSession("plans")).toMatchObject({ mode: "plan", senderId: "b" });
  await setSession("run-b", ctxOf("b", { planMessageId: "card", runApproval: "signed" }));
  await answersAsBefore("plans-again", { agentSlug: "helper", responseMode: "conversation", mode: "plan" });
  expect(await getSession("plans-again")).toMatchObject({ mode: "plan", planMessageId: "card", runApproval: "signed" });
});
