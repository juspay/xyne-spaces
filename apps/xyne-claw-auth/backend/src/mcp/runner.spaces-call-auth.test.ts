import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  spawns: 0,
  calls: [] as Array<Record<string, unknown>>,
  live: { agentToken: "tok-1", workspaceId: "ws-1" } as
    | { agentToken: string; workspaceId: string }
    | null,
  bot: null as { token: string; botUserId: string; workspaceId: string } | null,
  // The agent's public-only token, when Spaces gives one.
  publicToken: "public-1" as string | null,
  // The run's kept Claw user token (lib/spaces-request-auth.ts), and who asked for it.
  userToken: undefined as string | undefined,
  tokenLookups: [] as unknown[][],
  personOnly: new Set<string>(),
  // What the data plane is asked to run, and its answer.
  executed: [] as Array<{ actor: unknown; dispatch: Record<string, unknown>; argsJson: string }>,
  reply: { facts: { id: "t1" } } as Record<string, unknown>,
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
vi.mock("../lib/data-plane.js", () => ({
  connectionActor: async (userId: string) => ({ orgId: "o1", userId }),
  executeSpacesCall: vi.fn(async (input: (typeof state.executed)[number]) => (state.executed.push(input), state.reply)),
}));
vi.mock("./executor.js", async () => {
  const { createFakeMcpService } = await import("./fake-mcp-service.testkit.js");
  const service = createFakeMcpService(async () => new FakeClient());
  return { mcpExecutor: () => service, mcpServiceConfigured: () => true };
});
vi.mock("../lib/mcp-tool-name-index.js", () => ({ recordKnownMcpTools: vi.fn(async () => undefined) }));
vi.mock("../tool-sync.js", () => ({ recordServerTools: vi.fn(async () => undefined) }));
vi.mock("./connector-definitions.js", () => ({
  resolveConnectorDefinitionForUser: vi.fn(async () => ({
    transport: "stdio",
    writeTools: [],
    buildStdioCommand: () => ({ cmd: "node", args: [], env: {} }),
  })),
}));
vi.mock("./static-adapters.js", () => ({ STATIC_ADAPTERS: {} }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveAgentSpacesAuth: vi.fn(async (args: { publicFor?: string }) =>
    args.publicFor === "spaces-user" ? (state.publicToken ? { ...state.live, agentToken: state.publicToken } : null) : state.live),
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
  runIsPersonOnly: vi.fn(async (runId: string) => state.personOnly.has(runId)),
  mintSpacesHostToken: (scope: Record<string, string>) => `host:${scope["user"]}:${scope["ws"]}:${scope["server"]}${scope["run"] ? `:${scope["run"]}` : ""}`,
}));
vi.mock("../db.js", () => ({
  prisma: { agent: { findFirst: vi.fn(async () => null) } },
}));
vi.mock("../crypto.js", () => ({ decrypt: (v: string) => v }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { callTool, evictSessionLocal, prepareDispatch } = await import("./runner.js");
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
    state.publicToken = "public-1";
    state.userToken = undefined;
    state.tokenLookups = [];
    state.personOnly.clear();
    state.executed = [];
    state.reply = { facts: { id: "t1" } };
  });

  it("runs a Spaces call at the data plane as the run's user, with the current agent token, and answers its facts", async () => {
    state.userToken = "user-jwt";
    const user = `u-${run}`;
    expect(await callTool(user, "xyne-spaces", CREDS, "spaces-create-ticket", { q: "a" }, undefined, undefined, undefined, "run-1")).toEqual({
      content: "spaces-create-ticket done (id: t1).",
      facts: { id: "t1" },
    });
    state.live = { agentToken: "tok-2", workspaceId: "ws-1" };
    await callTool(user, "xyne-spaces", CREDS, "spaces-create-ticket", { q: "b" }, undefined, undefined, undefined, "run-1");
    expect(state.spawns).toBe(0);
    expect(state.executed.map((e) => [e.actor, e.argsJson, e.dispatch["meta"]])).toEqual([
      [{ orgId: "o1", userId: user }, '{"q":"a"}', { xyneSpacesAuth: { agentToken: "tok-1", clawUserToken: "user-jwt" } }],
      [{ orgId: "o1", userId: user }, '{"q":"b"}', { xyneSpacesAuth: { agentToken: "tok-2", clawUserToken: "user-jwt" } }],
    ]);
    expect(state.executed[0]?.dispatch).toMatchObject({
      // `run-1` here is where the user token is kept, not a run's session: the host token names
      // no run, so the relay acts as the token's person (an approved Flow card's write).
      connector: { credentials: { inline: { clawUserToken: "user-jwt", hostToken: "host:spaces-user:ws-1:xyne-spaces" } } },
    });
  });

  it("refuses a Spaces call without the person's Claw user token: outside a run, a run without one, or the agent's bot", async () => {
    const user = `u-${run}`;
    const refused = { reason: "spaces-user-token-required", message: expect.stringContaining("runs only as the person who approves it") };
    await expect(callTool(user, "xyne-spaces", { ...CREDS, clawUserToken: "stored" }, "spaces-search", {})).rejects.toMatchObject(refused);
    await expect(callTool(user, "xyne-spaces", CREDS, "spaces-search", {}, undefined, undefined, undefined, "run-2")).rejects.toMatchObject(refused);
    state.userToken = "user-jwt";
    state.live = null;
    state.bot = { token: "app-tok", botUserId: user, workspaceId: "ws-1" };
    await expect(callTool(user, "xyne-spaces", CREDS, "spaces-search", {}, undefined, undefined, undefined, "run-1")).rejects.toMatchObject(refused);
    expect(state.tokenLookups).toEqual([["run-2", "spaces-user", "ws-1"]]);
    expect(state.executed).toEqual([]);
  });

  it("never makes an approved write with public-only access", async () => {
    state.personOnly.add("run-1");
    await expect(callTool(`u-${run}`, "xyne-spaces", CREDS, "spaces-create-ticket", {}, undefined, undefined, undefined, "run-1")).rejects.toMatchObject({ reason: "spaces-user-token-required" });
    expect(state.executed).toEqual([]);
  });

  it("throws a failed Spaces call with its upstream status only", async () => {
    state.userToken = "user-jwt";
    state.reply = { isError: true, httpStatus: 404 };
    await expect(callTool(`u-${run}`, "xyne-spaces", CREDS, "spaces-update-ticket", {}, undefined, undefined, undefined, "run-1")).rejects.toMatchObject({
      message: "spaces-update-ticket failed",
      httpStatus: 404,
    });
  });

  it("dispatches a run's call with its Claw user token, or the agent's bot token", async () => {
    state.userToken = "user-jwt";
    const d = await prepareDispatch(`u-${run}`, "xyne-spaces", { credentials: CREDS }, "spaces-search", {}, undefined, undefined, {}, {}, "run-1");
    expect(d.meta).toEqual({ xyneSpacesAuth: { agentToken: "tok-1", clawUserToken: "user-jwt" } });
    // The verified run session (/sessions/:sessionId/mcp/call): its host token names the run.
    expect(d.connector.credentials).toMatchObject({ inline: { hostToken: "host:spaces-user:ws-1:xyne-spaces:run-1" } });
    state.live = null;
    state.bot = { token: "app-tok", botUserId: `u-${run}`, workspaceId: "ws-1" };
    const bot = await prepareDispatch(`u-${run}`, "xyne-spaces", { credentials: CREDS }, "spaces-search", {}, undefined, undefined, {}, {}, "run-1");
    expect(bot.meta).toEqual({ xyneSpacesAuth: { token: "app-tok" } });
  });

  it("gives a person's run without their token public content only, never the agent's own access", async () => {
    state.personOnly.add("run-1");
    const dispatch = (runId: string) => prepareDispatch(`u-${run}`, "xyne-spaces", { credentials: CREDS }, "spaces-search", {}, undefined, undefined, {}, {}, runId);
    const d = await dispatch("run-1");
    expect(d.meta).toEqual({ xyneSpacesAuth: { agentToken: "public-1" } });
    expect(JSON.stringify(d)).not.toContain("tok-1");
    // Spaces gives no public-only token: refused.
    state.publicToken = null;
    await expect(dispatch("run-1")).rejects.toThrow(/access of the person who asked/);
    // With their token it runs as them; a run that isn't a person's still uses the agent's access.
    expect((await dispatch("run-2")).meta).toEqual({ xyneSpacesAuth: { agentToken: "tok-1" } });
    state.userToken = "user-jwt";
    expect((await dispatch("run-1")).meta).toEqual({ xyneSpacesAuth: { agentToken: "tok-1", clawUserToken: "user-jwt" } });
  });

  it("refuses a person's run the app's credentials, which an agent not added to the workspace falls back to", async () => {
    state.personOnly.add("run-1");
    state.live = null;
    state.userToken = "user-jwt";
    const app = { url: "https://spaces.example", token: "app-tok", authMode: "app", userId: "bot-1", workspaceId: "ws-1" };
    const dispatch = (runId: string) => prepareDispatch(`u-${run}`, "xyne-spaces", { credentials: app }, "spaces-search", {}, undefined, undefined, {}, {}, runId);
    await expect(dispatch("run-1")).rejects.toThrow(/access of the person who asked/);
    expect((await dispatch("run-2")).meta).toEqual({ xyneSpacesAuth: { token: "app-tok" } });
  });

  it("does not attach Spaces auth to other servers", async () => {
    const user = `u-${run}`;
    await callTool(user, "bitbucket", { token: "bb-1" }, "list", {});
    expect(state.calls[0]?.["_meta"]).toBeUndefined();
    await evictSessionLocal(user, "bitbucket");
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
      connector: { serverType: "xyne-spaces", credentials: { inline: { agentToken: "tok-9", workspaceId: "ws-1", hostToken: "host:spaces-user:ws-1:xyne-spaces" } } },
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
