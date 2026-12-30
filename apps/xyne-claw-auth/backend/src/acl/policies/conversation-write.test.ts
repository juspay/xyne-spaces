import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * conversation.write and read against the real backstop over an in-memory store. A Spaces thread
 * asks Spaces before anything is claimed: only "ok" for one of the person's ids lets them in;
 * "denied" or "unknown" (Spaces doesn't know the id, or is down) refuses and claims nothing.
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
const { claimAtCreation, mayWrite, openHistory, read, write } = await import("./conversation.js");
const { settle } = await import("../guard.js");

const A: Principal = { kind: "user", userId: "a", ids: ["a", "a-spaces"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "b", ids: ["b", "b-spaces"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "c", ids: ["c"], orgId: "org-2" };
const as = <T>(p: Principal, fn: () => Promise<T> | T) => runAs(p, async () => fn());
/** write() as a guard settles it: its claim, if any, made. */
const writes = (p: Principal, id: string) => as(p, async () => settle(await write(p, id)));
/** claimAtCreation as its callers run it: already acting as the owner (a job as its owner, an app run as its person). */
type Claimed = Parameters<typeof claimAtCreation>[0];
const claimAs = (c: Claimed) => as(
  c.userId === "agent"
    ? { kind: "run", userId: "agent", ids: ["agent"], orgId: c.orgId, sessionId: "s-claim", agentSlug: c.agentSlug! }
    : { kind: "user", userId: c.userId, ids: [...c.ids], orgId: c.orgId },
  () => claimAtCreation(c),
);
const claimJob = (userId: string, orgId: string, id: string) => claimAs({ userId, ids: [userId], orgId, id, kind: "scheduled" });
const claimApp = (userId: string, id: string) => claimAs({ userId, ids: [userId], orgId: "org-1", id, kind: "app" });
const THREAD_A = "cthreada00000000000000000";
const rows = () => state.tables["Conversation"]!.map((r) => `${r["id"]}:${r["ownerUserId"]}`).sort();

beforeEach(() => {
  state.verdicts = new Map();
  state.fallback = "denied";
  state.asked = [];
  state.tables = { Conversation: [{ id: "cthreada00000000000000000", ownerUserId: "a", orgId: "org-1", kind: "thread" }] };
});

describe("conversation.write: a Spaces thread", () => {
  it("refuses an unclaimed thread Spaces denies under every id, and claims nothing", async () => {
    expect(await writes(B, "cthreadnew000000000000000")).toBe(false);
    expect(await writes(C, "cthreadnew000000000000000__branch__m1")).toBe(false);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
    expect(state.asked).toEqual(expect.arrayContaining(["cthreadnew000000000000000|b", "cthreadnew000000000000000|b-spaces", "cthreadnew000000000000000|c"]));
  });

  it("lets a member in when Spaces says ok for any of their ids, and claims an unclaimed thread for them", async () => {
    state.verdicts.set("cthreadnew000000000000000|b-spaces", "ok");
    expect(await writes(B, "cthreadnew000000000000000")).toBe(true);
    expect(rows()).toEqual(["cthreada00000000000000000:a", "cthreadnew000000000000000:b"]);
  });

  it("lets a member into someone else's thread without taking it", async () => {
    state.verdicts.set("cthreada00000000000000000|b", "ok");
    expect(await writes(B, "cthreada00000000000000000")).toBe(true);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });

  it("refuses the owner once Spaces denies them (they left the channel)", async () => {
    expect(await writes(A, "cthreada00000000000000000")).toBe(false);
  });

  it("while Spaces can't say, only the thread's owner keeps writing; nothing is claimed", async () => {
    state.fallback = "unknown";
    expect(await writes(B, "cthreadnew000000000000000")).toBe(false);
    expect(await writes(B, "cthreada00000000000000000")).toBe(false);
    expect(await writes(A, "cthreada00000000000000000")).toBe(true);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });

  it("refuses the owner too once Spaces denies every one of their ids", async () => {
    state.fallback = "denied";
    expect(await writes(A, "cthreada00000000000000000")).toBe(false);
  });

  it("refuses the owner once Spaces denies their Spaces id, though it doesn't know their Claw id", async () => {
    state.verdicts.set(`${THREAD_A}|a`, "unknown");
    state.verdicts.set(`${THREAD_A}|a-spaces`, "denied");
    expect(await writes(A, THREAD_A)).toBe(false);
    expect(await as(A, () => read(A, THREAD_A))).toBe(false);
  });

  it("treats a mix of denied and unknown as a refusal", async () => {
    state.verdicts.set("cthreadnew000000000000000|b", "denied");
    state.verdicts.set("cthreadnew000000000000000|b-spaces", "unknown");
    expect(await writes(B, "cthreadnew000000000000000")).toBe(false);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });
});

const CHAT = "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e5f";

describe("conversation.write: Claw's own ids", () => {
  it("claims a direct chat for its first writer without asking Spaces, and refuses everyone else", async () => {
    expect(await writes(A, CHAT)).toBe(true);
    expect(await writes(B, CHAT)).toBe(false);
    expect(await writes(C, CHAT)).toBe(false);
    expect(state.asked).toEqual([]);
    expect(rows()).toEqual([`${CHAT}:a`, "cthreada00000000000000000:a"]);
  });

  it.each(["chat-1", "chat-", "chat-hello", `x${CHAT}`, `${CHAT}0`])("refuses a new chat whose id isn't chat-<uuid>: %s", async (id) => {
    expect(await writes(A, id)).toBe(false);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });

  it("refuses a person with no org and a service", async () => {
    const noOrg = { ...A, orgId: undefined } as Principal;
    expect(await writes(noOrg, CHAT)).toBe(false);
    const svc: Principal = { kind: "service", name: "xyne-spaces" };
    expect(await writes(svc, CHAT)).toBe(false);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });
});

describe("conversation kinds a person may not claim", () => {
  const ids = ["app_x_1_default", "automation-0f3c", "agent-helper-1", "a2a_s1", "scheduled_job-1_1"];

  it("refuses a person writing an id of an app, an automation, an agent or a delegation, or a job's run, and claims none", async () => {
    for (const id of ids) expect(await writes(A, id)).toBe(false);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
  });

  it("refuses reading an automation's, an agent's or a delegation's conversation even with an owner row", async () => {
    state.tables["Conversation"]!.push(
      { id: "automation-0f3c", ownerUserId: "a", orgId: "org-1", kind: "automation" },
      { id: "a2a_s1", ownerUserId: "a", orgId: "org-1", kind: "a2a" },
    );
    expect(await as(A, () => read(A, "automation-0f3c"))).toBe(false);
    expect(await as(A, () => read(A, "a2a_s1"))).toBe(false);
  });

  it("a job's run conversation: claimed by the scheduler for the job's owner, theirs alone to read and write", async () => {
    expect(await claimJob("a", "org-1", "scheduled_job-1_1")).toBe(true);
    expect(await as(A, () => read(A, "scheduled_job-1_1"))).toBe(true);
    expect(await writes(A, "scheduled_job-1_1")).toBe(true);
    expect(await as(B, () => read(B, "scheduled_job-1_1"))).toBe(false);
    expect(await writes(B, "scheduled_job-1_1")).toBe(false);
    await expect(claimJob("a", "org-1", "chat-1")).rejects.toThrow(/not a scheduled/);
    // The kind is stored with the claim, and read from the row.
    expect(state.tables["Conversation"]!.find((r) => r["id"] === "scheduled_job-1_1")?.["kind"]).toBe("scheduled");
  });

  it("an app's conversation: claimed for the person running the app; its owner reads it, nobody writes it", async () => {
    expect(await claimApp("a", "app_x_1_default")).toBe(true);
    expect(await claimApp("a", "app_x_1_default")).toBe(true);
    // Someone else's app thread is not run into.
    expect(await claimApp("b", "app_x_1_default")).toBe(false);
    expect(await as(A, () => read(A, "app_x_1_default"))).toBe(true);
    expect(await as(B, () => read(B, "app_x_1_default"))).toBe(false);
    expect(await writes(A, "app_x_1_default")).toBe(false);
    // Naming an unclaimed app id claims nothing.
    expect(await writes(B, "app_y_2_default")).toBe(false);
    expect(await as(B, () => read(B, "app_y_2_default"))).toBe(false);
    await expect(claimApp("a", "chat-9")).rejects.toThrow(/not a app/);
    expect(rows()).toEqual(["app_x_1_default:a", "cthreada00000000000000000:a"]);
  });
});

describe("an id of no known kind", () => {
  it("is nobody's: no person claims, reads or writes it, even with a row", async () => {
    for (const id of ["daily_brief_a_2026", "whatsapp-919", "slack-T1-C1", "eval-x", "desk-canvas-1", "awaken_a", "thread-x"]) {
      expect(await writes(A, id)).toBe(false);
    }
    state.tables["Conversation"]!.push({ id: "desk-canvas-1", ownerUserId: "a", orgId: "org-1", kind: "other" });
    expect(await as(A, () => read(A, "desk-canvas-1"))).toBe(false);
    expect(state.asked).toEqual([]);
  });
});

describe("claimAtCreation", () => {
  it("claims a minted chat with its kind; a row's kind is what reads and writes go by", async () => {
    expect(await claimAs({ userId: "a", ids: ["a"], orgId: "org-1", id: "chat-minted", kind: "direct" })).toBe(true);
    expect(state.tables["Conversation"]!.find((r) => r["id"] === "chat-minted")?.["kind"]).toBe("direct");
    expect(await writes(A, "chat-minted")).toBe(true);
    expect(await writes(B, "chat-minted")).toBe(false);
    // A run's own conversation stays out of a person's reach once its row says so.
    state.tables["Conversation"]!.push({ id: "chat-auto", ownerUserId: "a", orgId: "org-1", kind: "automation" });
    expect(await as(A, () => read(A, "chat-auto"))).toBe(false);
    expect(await writes(A, "chat-auto")).toBe(false);
  });

  it("checks ownership against all of the runner's ids", async () => {
    state.tables["Conversation"]!.push({ id: "chat-held", ownerUserId: "a-spaces", orgId: "org-1", kind: "direct" });
    expect(await claimAs({ userId: "a", ids: ["a", "a-spaces"], orgId: "org-1", id: "chat-held", kind: "direct" })).toBe(true);
    expect(await claimAs({ userId: "b", ids: ["b", "b-spaces"], orgId: "org-1", id: "chat-held", kind: "direct" })).toBe(false);
  });

  it("refuses when someone else already holds the job's conversation: the scheduler must not dispatch", async () => {
    state.tables["Conversation"]!.push({ id: "scheduled_job-2_1", ownerUserId: "b", orgId: "org-1", kind: "scheduled" });
    expect(await claimJob("a", "org-1", "scheduled_job-2_1")).toBe(false);
    expect(await claimJob("b", "org-1", "scheduled_job-2_1")).toBe(true);
  });
});

describe("conversation.mayWrite", () => {
  const may = (p: Principal, id: string) => as(p, async () => settle(await mayWrite(p, id)));
  it("passes a new chat without making anyone its owner; the write that follows claims it", async () => {
    const id = "chat-3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    expect(await may(A, id)).toBe(true);
    expect(rows()).toEqual(["cthreada00000000000000000:a"]);
    expect(await writes(A, id)).toBe(true);
    expect(await may(A, id)).toBe(true);
    expect(await may(B, id)).toBe(false);
  });
});

describe("conversation.read", () => {
  it("is the owner's, or a Spaces member's for a thread; not any person of the org", async () => {
    state.tables["Conversation"]!.push({ id: "chat-1", ownerUserId: "a", orgId: "org-1", kind: "direct" });
    expect(await as(A, () => read(A, "chat-1__branch__m1"))).toBe(true);
    expect(await as(B, () => read(B, "chat-1"))).toBe(false);
    expect(await as(C, () => read(C, "chat-1"))).toBe(false);
    expect(await as(B, () => read(B, "cthreada00000000000000000"))).toBe(false);
    state.verdicts.set("cthreada00000000000000000|b-spaces", "ok");
    expect(await as(B, () => read(B, "cthreada00000000000000000"))).toBe(true);
    expect(rows()).toEqual(["chat-1:a", "cthreada00000000000000000:a"]);
  });
});

describe("conversation.write: a run", () => {
  const run: Principal = { kind: "run", userId: "a", ids: ["a"], orgId: "org-1", sessionId: "s-1", agentSlug: "helper" };

  it("may not claim an app's or a job's conversation by naming it, nor an id of no known kind", async () => {
    for (const id of ["app_x_1_default", "scheduled_job-1_1", "daily_brief_a", "desk-canvas-1", "whatsapp-1"]) {
      expect(await writes(run, id)).toBe(false);
    }
    expect(rows()).toEqual([`${THREAD_A}:a`]);
  });

  it("writes a job's conversation its person owns (claimed by the scheduler)", async () => {
    expect(await claimJob("a", "org-1", "scheduled_job-1_1")).toBe(true);
    expect(await writes(run, "scheduled_job-1_1")).toBe(true);
  });

  it("an agent's own run holds its agent's conversations only", async () => {
    const agentRun = (agentSlug: string): Principal => ({ kind: "run", userId: "agent", ids: ["agent"], orgId: "org-1", sessionId: `s-${agentSlug}`, agentSlug });
    expect(await claimAs({ userId: "agent", ids: ["agent"], orgId: "org-1", agentSlug: "helper", id: "scheduled_job-9_1", kind: "scheduled" })).toBe(true);
    expect(state.tables["Conversation"]!.find((r) => r["id"] === "scheduled_job-9_1")).toMatchObject({ ownerUserId: "agent", agentSlug: "helper" });
    expect(await writes(agentRun("helper"), "scheduled_job-9_1")).toBe(true);
    expect(await writes(agentRun("other"), "scheduled_job-9_1")).toBe(false);
    expect(await claimAs({ userId: "agent", ids: ["agent"], orgId: "org-1", agentSlug: "other", id: "scheduled_job-9_1", kind: "scheduled" })).toBe(false);
    // A delegation's conversation claimed by an agent's run is its agent's.
    expect(await writes(agentRun("helper"), "a2a_s9")).toBe(true);
    expect(state.tables["Conversation"]!.find((r) => r["id"] === "a2a_s9")).toMatchObject({ ownerUserId: "agent", agentSlug: "helper" });
    expect(await writes(agentRun("other"), "a2a_s9")).toBe(false);
    // A person's row names no agent.
    expect(await writes(run, "a2a_s10")).toBe(true);
    expect(state.tables["Conversation"]!.find((r) => r["id"] === "a2a_s10")?.["agentSlug"] ?? null).toBeNull();
  });

  it("claims a delegation's conversation as the run (delegated-run/start), then only its person writes it", async () => {
    expect(await writes(run, "a2a_s1")).toBe(true);
    expect(rows()).toEqual(["a2a_s1:a", "cthreada00000000000000000:a"]);
    const other: Principal = { ...run, userId: "b", ids: ["b"], sessionId: "s-2" };
    expect(await writes(other, "a2a_s1")).toBe(false);
  });
});

describe("conversation.openHistory: an approval card's texts from a Slack thread", () => {
  const SLACK = "slack-T1-C1-1700000000.1";
  const opens = (p: Principal, body: object, slug = "helper", convId = SLACK) => as(p, () => openHistory(p, convId, { params: { slug }, body } as never));

  it("are for the person whose run with this agent it was, and only for a card", async () => {
    state.tables["AgentRun"] = [{ id: "r1", conversationId: SLACK, agentSlug: "helper", orgId: "org-1", userId: "a-spaces" }];
    expect(await opens(A, { card: true })).toBe(true);
    expect(await opens(A, {})).toBe(false);
    expect(await opens(B, { card: true })).toBe(false);
    expect(await opens(A, { card: true }, "other")).toBe(false);
    expect(await opens(A, { card: true }, "helper", "slack-T1-C1-2")).toBe(false);
  });
});
