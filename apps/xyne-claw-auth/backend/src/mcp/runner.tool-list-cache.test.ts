import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  spawns: 0,
  listCalls: 0,
  tools: [{ name: "t1", description: "d", inputSchema: { type: "object" } }] as Array<Record<string, unknown>>,
  callError: "",
  listGate: null as Promise<void> | null,
  listError: "",
}));

const FakeClient = vi.hoisted(() => class {
  constructor() {
    state.spawns += 1;
  }
  async connect() {}
  getServerCapabilities() {
    return {};
  }
  async listTools() {
    state.listCalls += 1;
    if (state.listGate) await state.listGate;
    if (state.listError) throw new Error(state.listError);
    return { tools: state.tools };
  }
  async callTool() {
    throw new Error(state.callError);
  }
  async close() {}
});
vi.mock("./executor.js", async () => {
  const { createFakeMcpService } = await import("./fake-mcp-service.testkit.js");
  const service = createFakeMcpService(async () => new FakeClient());
  return { mcpExecutor: () => service, mcpServiceConfigured: () => true };
});
vi.mock("../lib/mcp-tool-name-index.js", () => ({
  recordKnownMcpTools: vi.fn(async () => undefined),
}));
const recordServerTools = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../tool-sync.js", () => ({ recordServerTools }));
vi.mock("./connector-definitions.js", () => ({
  resolveConnectorDefinitionForUser: vi.fn(async () => ({
    transport: "stdio",
    writeTools: [],
    buildStdioCommand: () => ({ cmd: "node", args: [], env: {} }),
  })),
  effectiveWriteTools: () => [],
}));
vi.mock("./static-adapters.js", () => ({ STATIC_ADAPTERS: {} }));
vi.mock("../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async () => null),
  spacesDbAvailable: () => false,
}));
vi.mock("../lib/spaces-session-server-types.js", () => ({ SPACES_SESSION_CREDENTIAL_SERVER_TYPES: new Set<string>() }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn(async () => null) }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../crypto.js", () => ({ decrypt: (v: string) => v }));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
const sent = vi.hoisted(() => [] as Array<{ channel: string; raw: string }>);
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ publish: async (channel: string, raw: string) => sent.push({ channel, raw }) }) } }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { DataPlaneError } = await import("../lib/data-plane.js");
const { listToolsForUser, listStoredConnectionTools, clearToolListCache, evictSession, evictSessionLocal, callTool, restartMcpServers, evictSessions } = await import("./runner.js");

let run = 0;
const user = (name: string) => `${name}-${run}`;

describe("listToolsForUser shared tool-list cache", () => {
  beforeEach(() => {
    run += 1;
    clearToolListCache();
    state.spawns = 0;
    state.listCalls = 0;
    state.callError = "";
    state.listGate = null;
    state.listError = "";
    state.tools = [{ name: "t1", description: "d", inputSchema: { type: "object" } }];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves every user from one listing for a shared-list server", async () => {
    const results = [];
    for (const name of ["u1", "u2", "u3"]) {
      results.push(await listToolsForUser(user(name), "jenkins", "Jenkins", {}));
    }
    expect(state.spawns).toBe(1);
    expect(state.listCalls).toBe(1);
    for (const r of results) expect(r.tools.map((t) => t.name)).toEqual(["t1"]);
  });

  it("lists the Spaces app-tools through the MCP service, once for every agent", async () => {
    await listToolsForUser(user("u1"), "xyne-spaces-app-tools", "App Tools", {}, "agent-a");
    await listToolsForUser(user("u1"), "xyne-spaces-app-tools", "App Tools", {}, "agent-b");
    await listToolsForUser(user("u2"), "xyne-spaces-app-tools", "App Tools", {}, "agent-c");
    expect(state.listCalls).toBe(1);
  });

  it("records a shared server's listing in the tool catalog, once per listing made", async () => {
    recordServerTools.mockClear();
    await listToolsForUser(user("u1"), "xyne-spaces", "Xyne Spaces", {});
    await listToolsForUser(user("u2"), "xyne-spaces", "Xyne Spaces", {});
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(recordServerTools.mock.calls).toEqual([["xyne-spaces", state.tools]]);
  });

  it("coalesces concurrent first listings onto one spawn", async () => {
    await Promise.all(
      ["u1", "u2", "u3", "u4"].map((name) => listToolsForUser(user(name), "reddit", "Reddit", {})),
    );
    expect(state.spawns).toBe(1);
    expect(state.listCalls).toBe(1);
  });

  it("keeps per-user listing for servers outside the shared set", async () => {
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    await listToolsForUser(user("u2"), "bitbucket", "Bitbucket", {});
    expect(state.spawns).toBe(2);
  });

  it("reuses a user's own listing for servers outside the shared set", async () => {
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", { token: "a" });
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", { token: "b" });
    expect(state.listCalls).toBe(1);
  });

  it("drops a user's list here and tells the other pods to", async () => {
    const { eventReader } = await import("../lib/channel-events.js");
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    sent.length = 0;
    await evictSession(user("u1"), "bitbucket", "helper");
    expect(sent.map(({ channel, raw }) => [channel, eventReader()(channel, raw)])).toEqual([["sealed:claw:mcp:evict", { userId: user("u1"), serverType: "bitbucket", agentSlug: "helper" }]]);
  });

  it("keeps a per-user listing with no expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-25T00:00:00Z"));
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    state.tools = [{ name: "t2", description: "", inputSchema: {} }];
    vi.setSystemTime(new Date("2026-10-05T00:00:00Z"));
    const later = await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(later.tools.map((t) => t.name)).toEqual(["t1"]);
    expect(state.listCalls).toBe(1);
  });

  it("lists again after the user's sessions are evicted", async () => {
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    await evictSessionLocal(user("u1"), "bitbucket");
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(state.listCalls).toBe(2);
  });

  it("bypasses the cache when fresh is requested", async () => {
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    await listToolsForUser(user("u2"), "jenkins", "Jenkins", {}, undefined, { fresh: true });
    expect(state.spawns).toBe(2);
    expect(state.listCalls).toBe(2);
  });

  it("does not cache an empty listing", async () => {
    state.tools = [];
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    state.tools = [{ name: "t2", description: "", inputSchema: {} }];
    const second = await listToolsForUser(user("u2"), "jenkins", "Jenkins", {});
    expect(second.tools.map((t) => t.name)).toEqual(["t2"]);
    expect(state.listCalls).toBe(2);
  });

  it("keeps the shared listing for the life of the pod", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-25T00:00:00Z"));
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    state.tools = [{ name: "t2", description: "", inputSchema: {} }];
    vi.setSystemTime(new Date("2026-10-05T00:00:00Z"));
    const later = await listToolsForUser(user("u2"), "jenkins", "Jenkins", {});
    expect(later.tools.map((t) => t.name)).toEqual(["t1"]);
    expect(state.listCalls).toBe(1);
  });

  it("shares built-in servers with fixed tool lists across users", async () => {
    for (const name of ["u1", "u2", "u3"]) {
      await listToolsForUser(user(name), "jenkins", "Jenkins", { token: name });
      await listToolsForUser(user(name), "google", "Google", { token: name });
    }
    expect(state.listCalls).toBe(2);
  });

  it("restart drops every tool list and closes every session", async () => {
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    const result = await restartMcpServers();
    expect(result.toolLists).toBe(2);
    state.tools = [{ name: "t2", description: "", inputSchema: {} }];
    const shared = await listToolsForUser(user("u2"), "jenkins", "Jenkins", {});
    const own = await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(shared.tools.map((t) => t.name)).toEqual(["t2"]);
    expect(own.tools.map((t) => t.name)).toEqual(["t2"]);
    expect(state.listCalls).toBe(4);
  });

  it("restart of one server type leaves the others cached", async () => {
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    await restartMcpServers("bitbucket");
    await listToolsForUser(user("u2"), "jenkins", "Jenkins", {});
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(state.listCalls).toBe(3);
  });

  it("drops cached listings when a call names a tool the server no longer has", async () => {
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    state.callError = "MCP error -32602: Tool old_tool not found";
    await expect(callTool(user("u1"), "bitbucket", {}, "old_tool", {})).rejects.toThrow(/not found/);
    await expect(callTool(user("u1"), "jenkins", {}, "old_tool", {})).rejects.toThrow(/not found/);
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    await listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    expect(state.listCalls).toBe(4);
  });

  it("keeps cached listings when a call fails for another reason", async () => {
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    state.callError = "upstream 502";
    await expect(callTool(user("u1"), "bitbucket", {}, "t1", {})).rejects.toThrow(/502/);
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {});
    expect(state.listCalls).toBe(1);
  });
});

describe("listToolsForUser cutoff for slow or failing servers", () => {
  const CUT = { cutoff: true };
  beforeEach(() => {
    run += 1;
    clearToolListCache();
    state.listCalls = 0;
    state.listGate = null;
    state.listError = "";
    state.tools = [{ name: "t1", description: "d", inputSchema: { type: "object" } }];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up on a hanging server at the cutoff, skips it, then serves the late result", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    state.listGate = new Promise<void>((resolve) => { release = resolve; });
    const first = listToolsForUser(user("u1"), "jenkins", "Jenkins", {}, undefined, CUT);
    const firstResult = expect(first).rejects.toThrow(/exceeded 1000ms/);
    await vi.advanceTimersByTimeAsync(1_000);
    await firstResult;
    await expect(listToolsForUser(user("u2"), "jenkins", "Jenkins", {}, undefined, CUT)).rejects.toThrow(/skipped/);
    release();
    await vi.advanceTimersByTimeAsync(0);
    const late = await listToolsForUser(user("u3"), "jenkins", "Jenkins", {}, undefined, CUT);
    expect(late.tools.map((t) => t.name)).toEqual(["t1"]);
    expect(state.listCalls).toBe(1);
  });

  it("skips a failing server for the backoff window, then retries", async () => {
    vi.useFakeTimers();
    state.listError = "connect ECONNREFUSED";
    await expect(listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT)).rejects.toThrow(/ECONNREFUSED/);
    await expect(listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT)).rejects.toThrow(/skipped/);
    expect(state.listCalls).toBe(1);
    state.listError = "";
    await vi.advanceTimersByTimeAsync(300_001);
    const tools = await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT);
    expect(tools.tools).toHaveLength(1);
    expect(state.listCalls).toBe(2);
  });

  it("lists again right away after a busy answer, even one that came after the cutoff", async () => {
    vi.useFakeTimers();
    const busy = () => new Promise<never>((_, reject) => setTimeout(() => reject(new DataPlaneError(429, "too many calls")), 5_000));
    const own = () => listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT);
    state.listGate = busy();
    const first = expect(own()).rejects.toThrow(/exceeded 1000ms/);
    await vi.advanceTimersByTimeAsync(5_000);
    await first;
    state.listGate = null;
    expect((await own()).tools).toHaveLength(1);

    const sealed = { ciphertext: "ct" } as Parameters<typeof listStoredConnectionTools>[3];
    const fetchTools = vi.fn(async () => [{ name: "t1", description: "d", inputSchema: {} }]);
    fetchTools.mockImplementationOnce(busy);
    const stored = () => listStoredConnectionTools(user("u1"), "jenkins", "Jenkins", sealed, fetchTools, undefined, undefined, CUT);
    const second = expect(stored()).rejects.toThrow(/exceeded 1000ms/);
    await vi.advanceTimersByTimeAsync(5_000);
    await second;
    expect((await stored()).tools).toHaveLength(1);
  });

  it("retries right away after the user reconnects or an admin restarts the server", async () => {
    state.listError = "401 bad credentials";
    await expect(listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT)).rejects.toThrow(/401/);
    await expect(listToolsForUser(user("u2"), "jenkins", "Jenkins", {}, undefined, CUT)).rejects.toThrow(/401/);
    state.listError = "";
    await evictSessionLocal(user("u1"), "bitbucket");
    await restartMcpServers("jenkins");
    await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT);
    await listToolsForUser(user("u2"), "jenkins", "Jenkins", {}, undefined, CUT);
    expect(state.listCalls).toBe(4);
  });

  it("does not apply the cutoff or skip to fresh health-check listings", async () => {
    state.listError = "boom";
    await expect(listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, CUT)).rejects.toThrow(/boom/);
    state.listError = "";
    const fresh = await listToolsForUser(user("u1"), "bitbucket", "Bitbucket", {}, undefined, { fresh: true });
    expect(fresh.tools).toHaveLength(1);
  });

  it("leaves callers without the cutoff option waiting for the listing", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    state.listGate = new Promise<void>((resolve) => { release = resolve; });
    const pending = listToolsForUser(user("u1"), "jenkins", "Jenkins", {});
    await vi.advanceTimersByTimeAsync(20_000);
    release();
    expect((await pending).tools).toHaveLength(1);
  });
});

it("closes many people's sessions of one connector, 500 at a time", async () => {
  const { mcpExecutor } = await import("./executor.js");
  const evict = vi.spyOn(mcpExecutor(), "evict").mockResolvedValue(undefined);
  await evictSessions(["agent:ag-1:eu", ...Array.from({ length: 500 }, (_, i) => `u${i}`)], "github");
  expect(evict.mock.calls.map(([keys]) => keys.length)).toEqual([500, 1]);
  expect(evict.mock.calls[0]![0].slice(0, 2)).toEqual(["agent:ag-1:eu:github", "u0:github"]);
  evict.mockRestore();
});
