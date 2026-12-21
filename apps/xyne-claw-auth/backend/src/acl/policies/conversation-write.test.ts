import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * conversation.write against the real backstop over an in-memory store. A Spaces thread asks
 * Spaces before anything is claimed: a person Spaces denies under every id is refused and claims
 * nothing; "unknown" (Spaces doesn't know the id, or is down) falls back to the owner row.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  verdicts: new Map<string, "ok" | "denied" | "unknown">(),
  fallback: "denied" as "ok" | "denied" | "unknown",
  asked: [] as string[],
}));

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0]!.trim() || undefined : undefined),
  checkConversationAccess: vi.fn(async (conversationId: string, userId: string) => {
    state.asked.push(`${conversationId}|${userId}`);
    return state.verdicts.get(`${conversationId}|${userId}`) ?? state.fallback;
  }),
}));
vi.mock("../../db.js", async () => {
  const { memoryDb } = await import("../memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../principal.js");
type Principal = import("../principal.js").Principal;
const { write } = await import("./conversation.js");

const A: Principal = { kind: "user", userId: "a", ids: ["a", "a-spaces"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "b", ids: ["b", "b-spaces"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "c", ids: ["c"], orgId: "org-2" };
const as = <T>(p: Principal, fn: () => Promise<T> | T) => runAs(p, async () => fn());
const rows = () => state.tables["Conversation"]!.map((r) => `${r["id"]}:${r["ownerUserId"]}`).sort();

beforeEach(() => {
  state.verdicts = new Map();
  state.fallback = "denied";
  state.asked = [];
  state.tables = { Conversation: [{ id: "thread-a", ownerUserId: "a", orgId: "org-1", kind: "thread" }] };
});

describe("conversation.write: a Spaces thread", () => {
  it("refuses an unclaimed thread Spaces denies under every id, and claims nothing", async () => {
    expect(await as(B, () => write(B, "thread-new"))).toBe(false);
    expect(await as(C, () => write(C, "thread-new__branch__m1"))).toBe(false);
    expect(rows()).toEqual(["thread-a:a"]);
    expect(state.asked).toEqual(expect.arrayContaining(["thread-new|b", "thread-new|b-spaces", "thread-new|c"]));
  });

  it("lets a member in when Spaces says ok for any of their ids, and claims an unclaimed thread for them", async () => {
    state.verdicts.set("thread-new|b-spaces", "ok");
    expect(await as(B, () => write(B, "thread-new"))).toBe(true);
    expect(rows()).toEqual(["thread-a:a", "thread-new:b"]);
  });

  it("lets a member into someone else's thread without taking it", async () => {
    state.verdicts.set("thread-a|b", "ok");
    expect(await as(B, () => write(B, "thread-a"))).toBe(true);
    expect(rows()).toEqual(["thread-a:a"]);
  });

  it("refuses the owner once Spaces denies them (they left the channel)", async () => {
    expect(await as(A, () => write(A, "thread-a"))).toBe(false);
  });

  it("on unknown, claims an unclaimed thread, keeps its owner writing, and refuses other members", async () => {
    state.fallback = "unknown";
    expect(await as(B, () => write(B, "thread-new"))).toBe(true);
    expect(rows()).toEqual(["thread-a:a", "thread-new:b"]);
    expect(await as(A, () => write(A, "thread-a"))).toBe(true);
    // Spaces is down: a member who doesn't own the row waits for Spaces to answer again.
    expect(await as(B, () => write(B, "thread-a"))).toBe(false);
    expect(await as(C, () => write(C, "thread-a"))).toBe(false);
    expect(rows()).toEqual(["thread-a:a", "thread-new:b"]);
  });

  it("treats a mix of denied and unknown as unknown, not as denied", async () => {
    state.verdicts.set("thread-new|b", "denied");
    state.verdicts.set("thread-new|b-spaces", "unknown");
    expect(await as(B, () => write(B, "thread-new"))).toBe(true);
    expect(rows()).toContain("thread-new:b");
  });
});

describe("conversation.write: Claw's own ids", () => {
  it("claims a direct chat for its first writer without asking Spaces, and refuses everyone else", async () => {
    expect(await as(A, () => write(A, "chat-1"))).toBe(true);
    expect(await as(B, () => write(B, "chat-1"))).toBe(false);
    expect(await as(C, () => write(C, "chat-1"))).toBe(false);
    expect(state.asked).toEqual([]);
    expect(rows()).toEqual(["chat-1:a", "thread-a:a"]);
  });

  it("refuses a person with no org and a service", async () => {
    const noOrg = { ...A, orgId: undefined } as Principal;
    expect(await as(noOrg, () => write(noOrg, "chat-2"))).toBe(false);
    const svc: Principal = { kind: "service", name: "xyne-spaces" };
    expect(await as(svc, () => write(svc, "chat-2"))).toBe(false);
    expect(rows()).toEqual(["thread-a:a"]);
  });
});
