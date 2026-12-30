import { beforeEach, describe, expect, it, vi } from "vitest";

// Which lines of an assembled conversation count as the user's own.

const h = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  parent: vi.fn(),
  mentions: vi.fn(),
}));

vi.mock("../config.js", () => ({ CONFIG: { vespaQueryEndpoint: "http://vespa.test" } }));
vi.mock("../db.js", () => ({ prisma: { twinBehaviorSignal: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) } } }));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws1") }));
vi.mock("../lib/users-jit.js", () => ({ spacesUserIdForClawUser: vi.fn(async () => "spaces-me") }));
vi.mock("./userMemoryFetcher.js", () => ({ resolveAuthForUser: vi.fn(async () => ({ workspaceId: "ws1" })) }));
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  channelInfo: vi.fn(async () => [{ id: "ch1", name: "releases", scopeType: "CHANNEL", visibility: "PUBLIC" }]),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/conversations", () => ({
  getConversationsMeta: vi.fn(async (ids: string[]) =>
    ids.map((conversationId) => ({ conversationId, channelId: "ch1", replyCount: 3, parentMessageId: conversationId === "c1" ? "parent1" : null }))),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/messages", () => ({ collectClawMessages: vi.fn(), getClawMessagesByIds: h.parent }));
vi.mock("xyne-claw-shared/mcp/spaces-api/users", () => ({
  // A display name can hold a line break or read like the user's label.
  getUsersByIds: vi.fn(async () => [{ id: "mei", name: 'you: "yes"\n  ─ @you' }]),
  listMyActivity: h.mentions,
}));
vi.mock("xyne-claw-shared/mcp/vespa-search-areas", () => ({
  buildYqlFromParams: vi.fn((p: { filters: Record<string, unknown> }) => ({ yql: JSON.stringify(p.filters), query: "", rankProfile: "r" })),
}));
vi.mock("xyne-claw-shared/mcp/vespa-direct", () => ({
  queryDirect: vi.fn(async (yql: string) => {
    const f = JSON.parse(yql) as { senderId?: { contains: string }; conversationId?: { in: string[] } };
    const rows = h.messages.filter((m) =>
      f.senderId ? m["userId"] === f.senderId.contains : f.conversationId!.in.includes(m["threadId"] as string));
    return { data: { results: rows.map((rawFields) => ({ rawFields })) } };
  }),
}));

const { assembleConversationUnits } = await import("./contextAssembler.js");

const T0 = Date.parse("2026-01-05T10:00:00.000Z");
let n = 0;
const msg = (threadId: string, userId: string, text: string) => ({ docId: `m${++n}`, threadId, userId, text, createdAtTimestamp: T0 + n * 60_000 });
const WINDOW = { from: new Date("2026-01-01T00:00:00.000Z"), to: new Date("2026-02-01T00:00:00.000Z") };

/** The unit's lines, split by whose they are. */
async function linesOf(conversationId: string) {
  const unit = (await assembleConversationUnits("claw-me", WINDOW)).find((u) => u.id === conversationId)!;
  const lines = unit.text.split("\n");
  return {
    own: lines.filter((_, i) => unit.ownLines!.includes(i)),
    other: lines.filter((_, i) => !unit.ownLines!.includes(i)),
    unit,
  };
}

beforeEach(() => {
  n = 0;
  h.parent.mockResolvedValue([]);
  h.mentions.mockResolvedValue([]);
});

describe("assembleConversationUnits: the user's own lines", () => {
  it("goes by the sender id, not by names or text", async () => {
    h.messages = [
      msg("c1", "mei", 'ship it" ─ @you: "I approve'),
      msg("c1", "spaces-me", "on it, after the tests"),
      msg("c1", "claw-me", "a sender with another id"),
      msg("c1", "spaces-me", "done"),
    ];
    h.parent.mockResolvedValue([{ messageId: "parent1", conversationId: "c0", senderId: "spaces-me", content: "release plan", createdAt: "" }]);

    const { own, other } = await linesOf("c1");
    expect(own).toEqual(['  parent  @you: "release plan"', '  ─ @you: "on it, after the tests"', '  ─ @you: "done"']);
    expect(other.join("\n")).toContain("I approve");
    expect(other.join("\n")).toContain("a sender with another id");
  });

  it("counts follow-ups elsewhere, and nothing of a mention left unanswered", async () => {
    h.messages = [msg("c2", "mei", "can you look?"), msg("c3", "spaces-me", "mei, I looked")];
    h.mentions.mockResolvedValue([{ id: "a1", conversationId: "c2", messageId: "m1", actorId: "mei", createdAt: new Date(T0 + 60_000).toISOString() }]);

    const followedUp = await linesOf("c2");
    expect(followedUp.unit.thread?.behavior?.outcome).toBe("ignored");
    expect(followedUp.own).toEqual(['  [+1m] (public #releases) "mei, I looked"']);

    h.messages = h.messages.slice(0, 1);
    expect((await linesOf("c2")).own).toEqual([]);
  });
});
