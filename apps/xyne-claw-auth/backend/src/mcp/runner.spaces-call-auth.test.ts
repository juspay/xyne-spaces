import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  spawns: 0,
  calls: [] as Array<Record<string, unknown>>,
  live: { agentToken: "tok-1", workspaceId: "ws-1" } as
    | { agentToken: string; workspaceId: string }
    | null,
  bot: null as { token: string; botUserId: string; workspaceId: string } | null,
  // The run's kept Claw user token (lib/spaces-request-auth.ts), and who asked for it.
  userToken: undefined as string | undefined,
  tokenLookups: [] as unknown[][],
  // The credentials each Spaces call was launched with.
  launches: [] as Array<Record<string, unknown>>,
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
    return { tools: [] };
  }
  async callTool(request: Record<string, unknown>) {
    state.calls.push(request);
    return { content: [{ type: "text", text: "ok" }] };
  }
  async close() {}
});
// The Spaces servers run in claw-auth: record what each in-process call is given.
const inProcess = vi.hoisted(() => [] as Array<{ serverType: string; tool: string; meta: unknown }>);
vi.mock("./spaces-in-process.js", () => ({
  runsInProcess: (t: string) => ["xyne-spaces", "xyne-dashboard", "xyne-spaces-app-tools"].includes(t),
  listSpacesToolsInProcess: () => [],
  callSpacesToolInProcess: async (serverType: string, _launch: unknown, tool: string, _args: unknown, meta: unknown) => {
    inProcess.push({ serverType, tool, meta });
    return { content: [{ type: "text", text: "ok" }] };
  },
}));
vi.mock("./executor.js", async () => {
  const { createFakeMcpService } = await import("./fake-mcp-service.testkit.js");
  const service = createFakeMcpService(async () => new FakeClient());
  return { mcpExecutor: () => service, mcpServiceConfigured: () => true };
});
vi.mock("../lib/mcp-tool-name-index.js", () => ({ recordKnownMcpTools: vi.fn(async () => undefined) }));
vi.mock("./connector-definitions.js", () => ({
  resolveConnectorDefinition: vi.fn(async () => ({
    transport: "stdio",
    writeTools: [],
    buildStdioCommand: (credentials: Record<string, unknown>) => {
      state.launches.push(credentials);
      return { cmd: "node", args: [], env: {} };
    },
  })),
}));
vi.mock("./static-adapters.js", () => ({ STATIC_ADAPTERS: {} }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveAgentSpacesAuth: vi.fn(async () => state.live),
}));
vi.mock("../lib/spaces-bot.js", () => ({
  getAgentBotAuth: vi.fn(async () => state.bot),
}));
vi.mock("../lib/users-jit.js", () => ({ spacesUserIdForClawUser: vi.fn(async () => "spaces-user") }));
vi.mock("../lib/spaces-request-auth.js", () => ({
  runClawUserToken: vi.fn(async (...args: unknown[]) => {
    state.tokenLookups.push(args);
    return state.userToken;
  }),
}));
vi.mock("../db.js", () => ({
  prisma: { agent: { findFirst: vi.fn(async () => null) } },
}));
vi.mock("../crypto.js", () => ({ decrypt: (v: string) => v }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { callTool, evictAllSessionsForUser, prepareDispatch } = await import("./runner.js");
const { applySpacesCallAuth } = await import("xyne-claw-shared/mcp/spaces-call-auth");

const CREDS = { url: "https://spaces.example", clawAgentId: "agent-1" };
let run = 0;

describe("xyne-spaces per-call auth", () => {
  beforeEach(async () => {
    run += 1;
    state.spawns = 0;
    state.calls = [];
    state.live = { agentToken: "tok-1", workspaceId: "ws-1" };
    state.bot = null;
    state.userToken = undefined;
    state.tokenLookups = [];
    state.launches = [];
  });

  it("runs in claw-auth with the current agent token on each call, no child process", async () => {
    const user = `u-${run}`;
    await callTool(user, "xyne-spaces", CREDS, "spaces-search", { q: "a" });
    state.live = { agentToken: "tok-2", workspaceId: "ws-1" };
    await callTool(user, "xyne-spaces", CREDS, "spaces-search", { q: "b" });
    expect(state.spawns).toBe(0);
    expect(inProcess.splice(0).map((c) => c.meta)).toEqual([
      { xyneSpacesAuth: { agentToken: "tok-1" } },
      { xyneSpacesAuth: { agentToken: "tok-2" } },
    ]);
  });

  it("uses the agent's bot token when the agent can't act for the user", async () => {
    const user = `u-${run}`;
    state.live = null;
    state.bot = { token: "app-tok", botUserId: user, workspaceId: "ws-1" };
    await callTool(user, "xyne-spaces", CREDS, "spaces-search", {});
    expect(inProcess.splice(0).map((c) => c.meta)).toEqual([{ xyneSpacesAuth: { token: "app-tok" } }]);
  });

  it("gives a person's run its Claw user token, for their Spaces id and workspace; never a stored one", async () => {
    state.userToken = "user-jwt";
    await callTool(`u-${run}`, "xyne-spaces", { ...CREDS, clawUserToken: "stored" }, "spaces-search", {}, undefined, undefined, undefined, "run-1");
    expect(state.tokenLookups).toEqual([["run-1", "spaces-user", "ws-1"]]);
    expect(state.launches).toMatchObject([{ agentToken: "tok-1", clawUserToken: "user-jwt" }]);
  });

  it("gives no Claw user token to a call outside a run, a run without one, or the agent's bot", async () => {
    const user = `u-${run}`;
    await callTool(user, "xyne-spaces", CREDS, "spaces-search", {});
    await callTool(user, "xyne-spaces", CREDS, "spaces-search", {}, undefined, undefined, undefined, "run-2");
    state.userToken = "user-jwt";
    state.live = null;
    state.bot = { token: "app-tok", botUserId: user, workspaceId: "ws-1" };
    await callTool(user, "xyne-spaces", { ...CREDS, clawUserToken: "stored" }, "spaces-search", {}, undefined, undefined, undefined, "run-1");
    expect(state.tokenLookups).toEqual([["run-2", "spaces-user", "ws-1"]]);
    expect(state.launches.map((c) => c["clawUserToken"])).toEqual([undefined, undefined, undefined]);
    expect(inProcess.splice(0).at(-1)?.meta).toEqual({ xyneSpacesAuth: { token: "app-tok" } });
  });

  it("does not attach Spaces auth to other servers", async () => {
    const user = `u-${run}`;
    await callTool(user, "bitbucket", { token: "bb-1" }, "list", {});
    expect(state.calls[0]?.["_meta"]).toBeUndefined();
    await evictAllSessionsForUser(user);
  });
});

describe("applySpacesCallAuth", () => {
  it("swaps the token and session id the Spaces tools read", () => {
    const env: NodeJS.ProcessEnv = { XYNE_SPACES_TOKEN: "old", XYNE_SPACES_SESSION_ID: "old-sess" };
    applySpacesCallAuth({ xyneSpacesAuth: { token: "new", sessionId: "new-sess" } }, env);
    // A call's user token is cleared when it carries none (no earlier call's user lingers).
    expect(env).toEqual({ XYNE_SPACES_TOKEN: "new", XYNE_SPACES_SESSION_ID: "new-sess", XYNE_SPACES_CLAW_USER_TOKEN: "" });
  });

  it("swaps the agent token the Spaces tools read", () => {
    const env: NodeJS.ProcessEnv = { XYNE_SPACES_AGENT_TOKEN: "old" };
    applySpacesCallAuth({ xyneSpacesAuth: { agentToken: "new" } }, env);
    expect(env).toEqual({ XYNE_SPACES_AGENT_TOKEN: "new", XYNE_SPACES_CLAW_USER_TOKEN: "" });
  });

  it("keeps the startup token when a call carries no auth", () => {
    const env: NodeJS.ProcessEnv = { XYNE_SPACES_TOKEN: "old" };
    for (const meta of [undefined, {}, { xyneSpacesAuth: { token: "" } }, { other: 1 }]) applySpacesCallAuth(meta, env);
    expect(env).toEqual({ XYNE_SPACES_TOKEN: "old", XYNE_SPACES_CLAW_USER_TOKEN: "" });
  });
});

describe("prepareDispatch", () => {
  it("decides the call without making it: session, launch, per-call auth and flags", async () => {
    state.spawns = 0;
    state.calls = [];
    state.live = { agentToken: "tok-9", workspaceId: "ws-1" };
    const d = await prepareDispatch("u-dispatch", "xyne-spaces", { credentials: CREDS }, "spaces-search", { q: "a" }, undefined, undefined, {
      upstreamCitation: true,
    });
    expect(state.spawns + state.calls.length).toBe(0);
    expect(d).toMatchObject({
      session: { key: "u-dispatch:xyne-spaces:ws:ws-1", serverType: "xyne-spaces" },
      connector: { serverType: "xyne-spaces", credentials: { inline: { agentToken: "tok-9", workspaceId: "ws-1" } } },
      tool: "spaces-search",
      arguments: { q: "a" },
      meta: { xyneSpacesAuth: { agentToken: "tok-9" } },
      flags: { upstreamCitation: true },
    });
    expect(d.session.fingerprint).toMatch(/^id:/);
    expect(d.session).not.toHaveProperty("launch");
  });

  it("names a vault-sealed connection by handle and fingerprints its ciphertext", async () => {
    const sealed = { scope: { org: "o", user: "u", path: "creds/mcp/user/s1" }, handle: "cred-0123456789abcdef", ciphertext: "ct-1" };
    const d = await prepareDispatch("u-sealed", "github", { credentials: {}, sealed: sealed as never }, "get_issue", {}, undefined, undefined, {});
    expect(d.connector).toEqual({ serverType: "github", credentials: { sealed: "cred-0123456789abcdef" } });
    expect(d.session.fingerprint).toMatch(/^seal:[0-9a-f]{32}$/);
  });
});
