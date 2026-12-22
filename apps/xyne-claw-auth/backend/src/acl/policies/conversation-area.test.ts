import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The conversation area's resource policies (attachment, chat-project, session,
 * conversation-artifact) against the real backstop over an in-memory store:
 * A owns, B is in A's org, C is in another org.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  spacesOk: new Set<string>(),
  spacesDown: false,
}));

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async (conversationId: string, userId: string) =>
    state.spacesOk.has(`${conversationId}|${userId}`) ? "ok" : state.spacesDown ? "unknown" : "denied"),
}));
vi.mock("../../db.js", async () => {
  const { memoryDb } = await import("../memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  // conversationOf's SQL: the artifact's conversation, in one org.
  db.raw = (sql) => {
    const [id, orgId] = sql.values as string[];
    return (state.tables["ConversationArtifact"] ?? [])
      .filter((a) => a["id"] === id && a["orgId"] === orgId)
      .map((a) => ({ conversationId: a["conversationId"] }));
  };
  return { prisma: db.client };
});

const { runAs } = await import("../principal.js");
type Principal = import("../principal.js").Principal;
const attachment = await import("./attachment.js");
const chatProject = await import("./chat-project.js");
const session = await import("./session.js");
const artifact = await import("./conversation-artifact.js");

const A: Principal = { kind: "user", userId: "a", ids: ["a", "a-spaces"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "b", ids: ["b"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "c", ids: ["c"], orgId: "org-2" };
const as = <T>(p: Principal, fn: () => Promise<T> | T) => runAs(p, async () => fn());

beforeEach(() => {
  state.spacesOk = new Set();
  state.spacesDown = false;
  state.tables = {
    ChatAttachment: [{ id: "att-a", uploaderUserId: "a-spaces", orgId: "org-1" }],
    ChatProject: [{ id: "proj-a", ownerUserId: "a", orgId: "org-1" }],
    Conversation: [{ id: "cthread100000000000000000", ownerUserId: "a", orgId: "org-1", kind: "thread" }],
    ChatMessage: [],
    ConversationArtifact: [{ id: "art-a", conversationId: "cthread100000000000000000", createdByUserId: "a", orgId: "org-1" }],
  };
});

describe("attachment.own / chatProject.own", () => {
  it("is the owner's, under any of their ids, and no one else's", async () => {
    expect(await as(A, () => attachment.own(A, "att-a"))).toBe(true);
    expect(await as(B, () => attachment.own(B, "att-a"))).toBe(false);
    expect(await as(C, () => attachment.own(C, "att-a"))).toBe(false);
    expect(await as(A, () => chatProject.own(A, "proj-a"))).toBe(true);
    expect(await as(B, () => chatProject.own(B, "proj-a"))).toBe(false);
    expect(await as(C, () => chatProject.own(C, "proj-a"))).toBe(false);
  });

  it("refuses a person with no org and a service", async () => {
    const noOrg: Principal = { ...A, orgId: undefined } as Principal;
    expect(await as(noOrg, () => attachment.own(noOrg, "att-a"))).toBe(false);
    const svc: Principal = { kind: "service", name: "xyne-claw" };
    expect(await as(svc, () => chatProject.own(svc, "proj-a"))).toBe(false);
  });
});

describe("session.own", () => {
  it("is only the run's own session", () => {
    const run: Principal = { kind: "run", userId: "a", ids: ["a"], orgId: "org-1", sessionId: "s1", agentSlug: "x" };
    expect(session.own(run, "s1")).toBe(true);
    expect(session.own(run, "s2")).toBe(false);
    expect(session.own(A, "s1")).toBe(false);
  });
});

describe("conversation-artifact", () => {
  it("lets the creator write, and no one else", async () => {
    expect(await as(A, () => artifact.write(A, "art-a"))).toBe(true);
    expect(await as(B, () => artifact.write(B, "art-a"))).toBe(false);
  });

  it("lets a thread member Spaces admits read, and opens the conversation only for that request", async () => {
    state.spacesOk.add("cthread100000000000000000|b");
    const { prisma } = await import("../../db.js");
    const found = () => prisma.conversationArtifact.findUnique({ where: { id: "art-a" } });
    expect(await as(B, async () => (await artifact.read(B, "art-a")) && !!(await found()))).toBe(true);
    // A new request starts with no grants.
    expect(await as(B, found)).toBeNull();
  });

  it("refuses a non-member, and another org's user even when Spaces says yes", async () => {
    expect(await as(B, () => artifact.read(B, "art-a"))).toBe(false);
    state.spacesOk.add("cthread100000000000000000|c");
    expect(await as(C, () => artifact.read(C, "art-a"))).toBe(false);
  });

  it("a thread follows conversation.read: Spaces denying every id refuses its owner and its writers too", async () => {
    state.tables["ChatMessage"]!.push({ id: "m1", conversationId: "cthread100000000000000000", userId: "b", orgId: "org-1" });
    expect(await as(B, () => artifact.participant(B, "cthread100000000000000000__branch__m9"))).toBe(false);
    expect(await as(A, () => artifact.participant(A, "cthread100000000000000000"))).toBe(false);
  });

  it("a thread while Spaces can't answer: its owner only, not someone who wrote in it", async () => {
    state.spacesDown = true;
    state.tables["ChatMessage"]!.push({ id: "m1", conversationId: "cthread100000000000000000", userId: "b", orgId: "org-1" });
    expect(await as(A, () => artifact.participant(A, "cthread100000000000000000"))).toBe(true);
    expect(await as(B, () => artifact.participant(B, "cthread100000000000000000"))).toBe(false);
  });

  it("counts a person who wrote in a chat as a participant, without asking Spaces", async () => {
    state.tables["ChatMessage"]!.push({ id: "m2", conversationId: "chat-x", userId: "b", orgId: "org-1" });
    expect(await as(B, () => artifact.participant(B, "chat-x__branch__m9"))).toBe(true);
  });

  it("never asks Spaces about a direct chat", async () => {
    state.spacesOk.add("chat-x|b");
    expect(await as(B, () => artifact.participant(B, "chat-x"))).toBe(false);
  });
});
