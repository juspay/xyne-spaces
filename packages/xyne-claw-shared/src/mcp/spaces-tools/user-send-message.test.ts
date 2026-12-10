import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  interact: vi.fn(),
  spacesFetchBuffer: vi.fn(),
  spacesFetch: vi.fn(),
  spacesFetchText: vi.fn(),
  search: vi.fn(),
  memorySearch: vi.fn(),
  appFetch: vi.fn(),
  appFetchBuffer: vi.fn(),
  getWorkspaceIdForUser: vi.fn(async (_userId: string) => "ws-1" as string | null),
}));

vi.mock("../xyne-spaces-client.js", () => mocks);
const { setMcpServersHost } = await import("./host.js");
setMcpServersHost({
  getWorkspaceIdForUser: (userId: string) => mocks.getWorkspaceIdForUser(userId),
  runtimeAuthHeaders: () => null,
  canvas: async () => {
    throw new Error("unused");
  },
});

process.env["ENCRYPTION_KEY"] ||= "00".repeat(32);
delete process.env["XYNE_SPACES_WORKSPACE_ID"];

async function sendTool() {
  const mod = await import("./xyne-spaces-tools.js");
  const tool = mod.tools.find((t) => t.name === "user-send-message");
  if (!tool) throw new Error("user-send-message tool not found");
  return tool;
}

function postedContent(): string {
  const init = mocks.spacesFetch.mock.calls[0]?.[1] as { body: string };
  return JSON.parse(init.body).content as string;
}

describe("user-send-message mentions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spacesFetch.mockResolvedValue({ conversationId: "conv-1", initialMessage: { messageId: "msg-1" } });
  });

  it("turns bracketed @Name[userId] into a mention", async () => {
    const tool = await sendTool();
    const res = await tool.handler({ channelId: "ch-1", content: "hello @Anurag Dwivedi[usr_anurag000000000]" }, { userId: "user-1", authMode: "user" });
    expect(res.isError).toBeFalsy();
    expect(postedContent()).toContain('data-mention-type="user" data-user-id="usr_anurag000000000"');
  });

  it("leaves bare @Name and @group as text: names are not looked up as the user", async () => {
    const tool = await sendTool();
    await tool.handler({ channelId: "ch-1", content: "hello @spaces and @Anurag Dwivedi" }, { userId: "user-1", authMode: "user" });
    expect(postedContent()).toBe("hello @spaces and @Anurag Dwivedi");
  });
});
