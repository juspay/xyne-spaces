import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const runs = vi.hoisted(() => new Set<string>());
const MARKER = "\u27e6xyne-ref:v1:run-task\u27e7";
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => (store.set(k, v), "OK"),
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    }),
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: async () => null }));
vi.mock("./data-plane.js", () => ({ runInputMarkers: async (id: string) => (runs.has(id) ? { task: MARKER } : undefined) }));

const s = await import("./session-context.js");
const ctx = (over: Record<string, unknown> = {}) => ({ conversationId: "c1", agentSlug: "helper", mentionedUserId: "u1", senderId: "user-a", responseMode: "conversation", ...over }) as never;

beforeEach(() => (store.clear(), runs.clear()));

describe("what a run is kept with", () => {
  const kinds: Array<[string, string, (id: string) => Promise<unknown>, (id: string) => Promise<unknown>, unknown]> = [
    ["session", "sealed:session:", (id) => s.setSession(id, ctx(), { skipConversationIndex: true }), s.getSession, { senderId: "user-a" }],
    ["conversation's session", "sealed:session-by-conv:", (id) => s.setSession("s", ctx({ conversationId: id })), (id) => s.getSessionByConv(id, "helper"), { senderId: "user-a" }],
    ["plan card", "sealed:", (id) => s.setActivePlanCard(id, "helper", { messageId: "user-a" } as never), (id) => s.getActivePlanCard(id, "helper"), { messageId: "user-a" }],
    ["plan approval", "sealed:plan-exec-meta:", (id) => s.setPlanExecMeta(id, "helper", { autoApproved: false, approvedTitles: ["user-a"] }), (id) => s.getPlanExecMeta(id, "helper"), { approvedTitles: ["user-a"] }],
    ["plan steps", "sealed:plan-last-todos:", (id) => s.setPlanLastTodos(id, "helper", [{ id: "1", title: "user-a", status: "pending" }]), (id) => s.getPlanLastTodos(id, "helper"), [{ title: "user-a" }]],
  ];

  it.each(kinds)("%s: reads back where it was written, and nowhere else", async (_name, prefix, write, read, expected) => {
    await write("one");
    const [key, raw] = [...store].find(([k]) => k.startsWith(prefix) && k.includes("one"))!;
    expect(await read("one")).toMatchObject(expected as object);
    expect(raw).not.toContain("user-a");
    store.set(key.replace("one", "two"), raw);
    expect(await read("two")).toBeNull();
    store.set(key, JSON.stringify(expected));
    expect(await read("one")).toBeNull();
  });

  it("keeps a session before its run exists only without its text, and with the run's marker after", async () => {
    await expect(s.setSession("s1", ctx({ task: "Build my brain" }))).rejects.toThrow("no stored run");
    expect(store.size).toBe(0);
    await s.setSession("s1", ctx({ task: "" }));
    expect(await s.getSession("s1")).toMatchObject({ senderId: "user-a", task: "" });
    runs.add("s1");
    await s.setSession("s1", ctx({ task: "Build my brain" }));
    expect(await s.getSession("s1")).toMatchObject({ task: MARKER });
  });

  it("goes from both places when the session is deleted, a twin's under its owner", async () => {
    await s.setSession("s1", ctx({ agentSlug: "digital-twin" }));
    expect(await s.getSessionByConv("c1", "digital-twin", "u1")).toMatchObject({ senderId: "user-a" });
    await s.deleteSession("s1");
    expect(store.size).toBe(0);
  });
});
