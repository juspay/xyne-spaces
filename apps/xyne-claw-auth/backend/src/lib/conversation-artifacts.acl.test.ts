import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * recordConversationArtifact against the real backstop: when another participant already holds
 * the conversation's row for a ref, a participant re-recording it makes it active again and
 * refreshes it (and the panel hears of it), through a grant on that one row. A non-participant,
 * or someone in another org, changes nothing.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  spacesOk: new Set<string>(),
  signalled: [] as string[],
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async (conversationId: string, userId: string) =>
    state.spacesOk.has(`${conversationId}|${userId}`) ? "ok" : "denied"),
}));
vi.mock("./panel-signals.js", () => ({ signalArtifacts: vi.fn((id: string) => { state.signalled.push(id); }) }));
vi.mock("./users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => undefined) }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(
    new Proxy({}, {
      get: (_t, model: string) => state.tables[model],
      set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
    }) as never,
    { ConversationArtifact: [["conversationId", "kind", "refId"]] },
  );
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { recordConversationArtifact } = await import("./conversation-artifacts.js");

const B: Principal = { kind: "user", userId: "b", ids: ["b"], orgId: "org-1" };
const D: Principal = { kind: "user", userId: "d", ids: ["d"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "c", ids: ["c"], orgId: "org-2" };

const record = (p: Principal) => runAs(p, () => recordConversationArtifact({
  conversationId: "cthread100000000000000000", kind: "PREVIEW", refService: "CLAW", refId: "sbx-1",
  title: "New title", url: "https://preview.example/new", createdByUserId: p.kind === "service" ? "" : p.userId,
}));
const row = () => state.tables["ConversationArtifact"]![0]!;

beforeEach(() => {
  state.spacesOk = new Set();
  state.signalled = [];
  state.tables = {
    Conversation: [],
    ChatMessage: [],
    ConversationArtifact: [{
      id: "art-a", conversationId: "cthread100000000000000000", kind: "PREVIEW", refService: "CLAW", refId: "sbx-1",
      title: "Old title", url: "https://preview.example/old", status: "STALE", createdByUserId: "a", orgId: "org-1",
    }],
  };
});

describe("recordConversationArtifact: a ref another participant recorded", () => {
  it("is refreshed and made active again by a thread member, who keeps it the creator's", async () => {
    state.spacesOk.add("cthread100000000000000000|b");
    const out = await record(B);
    expect(out).toMatchObject({ id: "art-a", status: "ACTIVE", title: "New title", url: "https://preview.example/new" });
    expect(row()).toMatchObject({ status: "ACTIVE", title: "New title", createdByUserId: "a", orgId: "org-1" });
    expect(state.signalled).toEqual(["cthread100000000000000000"]);
    expect(state.tables["ConversationArtifact"]).toHaveLength(1);
  });

  it("is left alone for a non-member, and for a member of another org", async () => {
    expect(await record(D)).toBeNull();
    state.spacesOk.add("cthread100000000000000000|c");
    expect(await record(C)).toBeNull();
    expect(row()).toMatchObject({ status: "STALE", title: "Old title", url: "https://preview.example/old" });
    expect(state.signalled).toEqual([]);
  });
});
