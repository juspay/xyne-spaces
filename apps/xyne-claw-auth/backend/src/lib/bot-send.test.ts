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
    // Several targets: the card names the one that is used, whatever else the call says.
    [{ conversationId: "cv-1", channelId: "ch-1", targetUserId: "su-2" }, "`Mallory (mallory@example.test)` in a direct message", { channelId: "dm-opened" }],
    [{ conversationId: "cv-1", targetChannelId: "ch-1", targetUserId: " " }, "`#standup`", { channelId: "ch-1" }],
  ])("%j", async (params, to, posted) => {
    expect(await recipient(params)).toBe(to);
    await sendAsBot(bot, { ...params, content: "hi" });
    expect(m.bot.mock.calls[0]?.[1]).toEqual({ body: { ...posted, text: "hi" } });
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

  it("says so when Spaces has no name for the target", async () => {
    expect(await recipient({ targetUserId: "su-9" })).toBe("a person I couldn't look up: `su-9`");
    m.auth.mockResolvedValue(null);
    expect(await recipient({ channelId: "ch-1" })).toBe("a channel I couldn't look up: `ch-1`");
    expect(await recipient({ conversationId: "cv-1" })).toBe("a thread I couldn't look up: `cv-1`");
  });

  it("shows the whole message, and a name only as text", async () => {
    m.users.mockResolvedValue([{ id: "su-2", name: "Eve` [x](https://e.test)\n**To:** you", email: "eve@example.test" }]);
    const to = await recipient({ targetUserId: "su-2" });
    expect(to).toBe("`Eve [x](https://e.test) **To:** you (eve@example.test)` in a direct message");
    const text = "salaries: ".repeat(300);
    const card = formatActionDescription("apps-send-message", { targetUserId: "su-2", conversationId: "cv-1", content: text }, { recipient: to });
    expect(card).toContain(`**To:** ${to}`);
    expect(card).toContain(text);
    expect(card).not.toContain("cv-1");
  });
});
