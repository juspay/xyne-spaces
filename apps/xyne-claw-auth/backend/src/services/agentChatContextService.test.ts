import { beforeEach, describe, expect, it, vi } from "vitest";

const getClawMessage = vi.fn();
vi.mock("xyne-claw-shared/mcp/spaces-api/messages", () => ({
  getClawMessage: (...args: unknown[]) => getClawMessage(...args),
}));
const ENC = "ENC:v1|tk-1|c2VhbGVkIHRleHQ=";
vi.mock("xyne-claw-shared/mcp/spaces-api/tickets", () => ({
  getSpacesTicket: async () => ({ id: "t1", xyneId: "PLAT-9", title: ENC, description: ENC, conversationId: "c3" }),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/canvases-calls", () => ({
  getClawCanvasesByIds: async () => [{ id: "cv1", title: ENC, viewAccessId: "va1" }],
  getClawCall: async () => ({ call: { id: "call1", title: ENC, status: "ENDED" } }),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/conversations", () => ({ listConversations: async () => [] }));
vi.mock("xyne-claw-shared/mcp/xyne-spaces-client", () => ({
  spacesFetch: vi.fn(),
  spacesFetchBuffer: vi.fn(),
}));
const apps = vi.hoisted(() => ({ memberOf: "ws-1", app: { title: "Board", ownerUserId: "owner", workspaceId: "ws-1", visibility: "PRIVATE", isArchived: false } }));
vi.mock("../db.js", () => ({ prisma: { artifactApp: { findUnique: async () => apps.app } } }));
vi.mock("../lib/spaces-db.js", async (original) => ({
  ...(await original<object>()),
  getWorkspaceIdForUser: async () => apps.memberOf,
  isWorkspaceMember: async (_ids: string[], workspaceId: string) => workspaceId === apps.memberOf,
}));

const { buildAttachedContextPayload, normalizeAttachedContext } = await import(
  "./agentChatContextService.js"
);

describe("context picked from the composer's @ menu", () => {
  beforeEach(() => getClawMessage.mockReset());

  it("accepts messages, people and shared files", () => {
    const { items, error } = normalizeAttachedContext([
      { type: "message", id: "m1", title: "Prakhar: Hey, what…", threadId: "c1" },
      { type: "user", id: "u1", title: "Samit Barai" },
      { type: "attachment", id: "a1", title: "recording.png", threadId: "c2" },
    ]);
    expect(error).toBeUndefined();
    expect(items.map(item => item.type)).toEqual(["message", "user", "attachment"]);
  });

  it("never puts sealed Spaces text into the prompt, only ids, titles the client sent and read hints", async () => {
    getClawMessage.mockResolvedValueOnce(
      { messageId: "m1", conversationId: "c1", senderId: "u9", content: ENC, createdAt: "2026-10-07T10:00:00Z" },
    );
    const res = await buildAttachedContextPayload([
      { type: "message", id: "m1", title: "Prakhar: Barclays…", threadId: "c1" },
      { type: "ticket", id: "t1", title: "PLAT-9" },
      { type: "canvas", id: "cv1", title: "Plan" },
      { type: "call", id: "call1", title: "Standup" },
    ], undefined, { threadConversationId: "c2", canvasViewAccessId: "va2" });
    expect(res.promptPrefix).not.toContain("ENC:v1");
    for (const text of [
      'Message "Prakhar: Barclays…" (id=m1)', "`spaces-message-detail` (messageId=m1)",
      "`spaces-tickets` (ticketId=t1)", "`spaces-messages` (conversationId=c3)",
      '"Plan" (id=cv1)', "`spaces-read-canvas` (viewAccessId=va1)",
      "Call: Standup (id=call1)", "`spaces-messages` (conversationId=c2)", "`spaces-read-canvas` (viewAccessId=va2)",
    ]) expect(res.promptPrefix).toContain(text);
  });

  it("names the person behind an @mention and the shared file's fetch tool", async () => {
    const res = await buildAttachedContextPayload([
      { type: "user", id: "u1", title: "Samit Barai" },
      { type: "attachment", id: "a1", title: "deck.pdf", threadId: "c2" },
    ]);
    expect(res.promptPrefix).toContain('"@Samit Barai" in the query means this person');
    expect(res.promptPrefix).toContain("spaces-fetch-attachment` (attachmentId=a1)");
    expect(getClawMessage).not.toHaveBeenCalled();
  });
});

it("describes an attached app only to someone who may open it", async () => {
  const attach = async (userId: string) => (await buildAttachedContextPayload([{ type: "app", id: "app-1", title: "Board" }], undefined, { userId })).promptPrefix;
  expect(await attach("owner")).toContain("my own app");
  expect(await attach("other")).toContain("This app is unavailable");
  apps.app.visibility = "WORKSPACE";
  expect(await attach("other")).toContain("read-only for me");
  apps.memberOf = "ws-2";
  for (const who of ["owner", "other"]) expect(await attach(who)).toContain("This app is unavailable");
});
