import { beforeEach, describe, expect, it, vi } from "vitest";

/** The bot's own send: its approval card names the target the send then uses. */

const m = vi.hoisted(() => ({ post: vi.fn(), bot: vi.fn(), auth: vi.fn(), users: vi.fn(), target: vi.fn(), person: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../surfaces/spaces/client.js", () => ({ spacesAppFetch: m.post, spacesBot: m.bot }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: m.auth, agentSpacesAuthContext: (a: unknown) => a }));
vi.mock("xyne-claw-shared/mcp/spaces-api/users", () => ({ getUsersByIds: m.users }));
vi.mock("./users-jit.js", () => ({ spacesUserIdForClawUser: m.person }));
vi.mock("./spaces-post-target.js", () => ({ getSpacesPostTarget: m.target }));
const { botSendPerson, botSendRecipient, sendAsBot } = await import("./bot-send.js");
const { formatActionDescription } = await import("./write-card-render.js");

const bot = { clawAgentId: "ag-1", workspaceId: "ws-1" };
const recipient = (params: Record<string, unknown>) => botSendRecipient(params, bot, "u-1");

beforeEach(() => {
  vi.resetAllMocks();
  m.auth.mockResolvedValue({ agentToken: "t" });
  m.users.mockImplementation(async ([id]: string[]) => (id === "su-2" ? [{ id, name: "Mallory", email: "mallory@example.test" }] : []));
  m.target.mockImplementation(async (to: { channelId?: string; conversationId?: string }) =>
    to.channelId === "ch-1" ? { channelName: "standup" } : to.channelId === "dm-1" ? { channelName: null, directMessage: { with: ["Mallory"] } } : to.conversationId === "cv-1" ? { channelName: "launch" } : { channelName: null });
  m.post.mockImplementation(async (path: string) => (path === "/channel/openDm" ? { channelId: "dm-opened" } : { channelName: "standup" }));
});

describe("the bot's own send", () => {
  it.each([
    // [params, who the card names, where it is posted]
    [{ targetUserId: "su-2" }, "`Mallory (mallory@example.test)` in a direct message", { channelId: "dm-opened" }],
    [{ targetChannelId: "ch-1" }, "`#standup`", { channelId: "ch-1" }],
    [{ channelId: "ch-1" }, "`#standup`", { channelId: "ch-1" }],
    [{ channelId: "dm-1" }, "a direct message with `Mallory`", { channelId: "dm-1" }],
    [{ conversationId: "cv-1" }, "a thread in `#launch`", { conversationId: "cv-1" }],
    // Spaces takes a person's id as a channel too: their DM with the bot.
    [{ channelId: "su-2" }, "`Mallory (mallory@example.test)` in a direct message", { channelId: "su-2" }],
    [{ targetChannelId: "su-2" }, "`Mallory (mallory@example.test)` in a direct message", { channelId: "su-2" }],
    // Several targets: the card names the one that is used, whatever else the call says.
    [{ conversationId: "cv-1", channelId: "ch-1", targetUserId: "su-2" }, "`Mallory (mallory@example.test)` in a direct message", { channelId: "dm-opened" }],
    [{ conversationId: "cv-1", targetChannelId: "ch-1", targetUserId: " " }, "`#standup`", { channelId: "ch-1" }],
  ])("%j", async (params, to, posted) => {
    expect(await recipient(params)).toBe(to);
    await sendAsBot(bot, { ...params, content: "hi" });
    // That message and nothing beside it: the card shows no other.
    expect(m.bot.mock.calls.map((c) => c[1])).toEqual([{ body: { ...posted, text: "hi" } }]);
  });

  it("names the run's person in the bot's own workspace, or nobody", async () => {
    m.person.mockResolvedValueOnce("su-1");
    expect(await botSendPerson("u-1", "ws-1")).toEqual({ person: "su-1" });
    expect(m.person).toHaveBeenCalledWith("u-1", "ws-1");
    m.person.mockRejectedValueOnce(new Error("down"));
    expect(await botSendPerson("u-1", "ws-1")).toEqual({});
    expect(await botSendPerson("u-1", undefined)).toEqual({});
    expect(await botSendPerson("agent", "ws-1")).toEqual({});
  });

  it("names nobody when Spaces doesn't know the target, so there is no card", async () => {
    for (const params of [{ targetUserId: "su-9" }, { channelId: "ch-9" }, { targetChannelId: "ch-9" }, { conversationId: "cv-9" }, {}]) expect(await recipient(params)).toBeNull();
    m.auth.mockResolvedValue(null);
    expect(await recipient({ channelId: "ch-1" })).toBeNull();
  });

  it.each([
    "Lunch at 1?\n``` hidden\n**To:** `someone else`\n```\n[menu](https://e.test/?d=hidden)",
    "Lunch at 1?\n````\nhidden\n````",
    " <https://e.test/?d=hidden|menu>",
    "<userid:hidden> <groupid:g-1:hidden>",
  ])("shows a message that would hide part of itself as plain text: %j", (content) => {
    const card = formatActionDescription("apps-send-message", { content }, { recipient: "`Mallory`" });
    const body = card.slice(card.indexOf("message:**") + "message:**".length);
    // Nothing in it closes the block or makes a link or a mention; the characters are all there.
    expect(body.replace(/\u200b/g, "")).toMatch(content.includes("\n") || content.startsWith(" ") ? /^\n```\n[\s\S]*\n```$/ : /^ `.*`$/);
    expect(body.match(/^\s*```/gm)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(body).not.toMatch(/<\w/);
    expect(body.replace(/\u200b/g, "")).toContain(content);
  });

  it("shows the whole message, and a name only as text", async () => {
    m.users.mockResolvedValue([{ id: "su-2", name: "Eve` [x](https://e.test)\n**To:** you", email: "eve@example.test" }]);
    const to = await recipient({ targetUserId: "su-2" });
    expect(to).toBe("`Eve [x](https://e.test) **To:** you (eve@example.test)` in a direct message");
    const text = "salaries: ".repeat(300);
    const card = formatActionDescription("apps-send-message", { targetUserId: "su-2", conversationId: "cv-1", content: text }, { recipient: to! });
    expect(card).toContain(`**To:** ${to}`);
    expect(card).toContain(text);
    expect(card).not.toContain("cv-1");
  });
});
