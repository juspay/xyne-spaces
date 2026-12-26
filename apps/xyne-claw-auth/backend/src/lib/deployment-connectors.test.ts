import { beforeEach, describe, expect, it, vi } from "vitest";

// A connector the deployment configures ("tools-x") for org-1 only, on for everyone there, whatever rows exist.
const state = vi.hoisted(() => ({ configured: true, enabled: true, check: "ping" }));
const CREDS = { baseUrl: "https://tools.example", apiKey: "k" };
vi.mock("../mcp/extra-connectors.js", () => {
  const envCredentials = (type: string, orgId: string | null | undefined) =>
    type !== "tools-x" ? undefined : state.configured && orgId === "org-1" ? { connectionId: "env:tools-x", credentials: CREDS } : null;
  return {
    EXTRA_CONNECTORS: {
      sharedToolListTypes: [],
      platformInternalTypes: [],
      globalConnectors: [{ serverType: "tools-x", available: (orgId: string | null | undefined) => !!envCredentials("tools-x", orgId) }],
      envCredentials,
    },
  };
});
vi.mock("../mcp/static-adapters.js", () => ({
  STATIC_ADAPTERS: {
    "tools-x": { type: "tools-x", transport: "http", credentialFields: [], get healthCheck() { return { name: state.check, params: {} }; } },
    grafana: { type: "grafana", transport: "http", credentialFields: [{ name: "token" }], healthCheck: { name: "ping", params: {} } },
  },
}));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../routes/oauth-token.js", () => ({ isOAuthConnector: () => false }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => null) }));
vi.mock("./spaces-bot.js", () => ({ getAgentBotAuth: vi.fn() }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn(), clawAgentIdForSlug: vi.fn() }));
vi.mock("./mcp-credential-vault.js", () => ({
  mcpScopeOf: async (ref: { orgId?: string }) => ({ org: ref.orgId ?? "org-1", user: "u", path: "p" }),
  sealedColumns: (ct: string) => ({ encryptedCreds: ct }),
  sealedMcpCredential: async () => ({ scope: { org: "org-1", user: "u", path: "p" }, handle: "cred", ciphertext: "ct" }),
}));
const row = { id: "row-1", mcpServerId: "srv-x", agentId: "a", subagentDefinitionId: "s", slug: "default", nonOverridable: true, encryptedCreds: "ct", iv: null, authTag: null };
// Rows saved for it: none, unless a test says so.
const db = vi.hoisted(() => ({ orgId: "org-1" as string | null, saved: false }));
const saved = async () => (db.saved ? row : null);
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: async () => ({ orgId: db.orgId }) },
    mcpServer: {
      findUnique: async () => ({ id: "srv-x", type: "tools-x", isOauth: false, enabled: state.enabled }),
      findMany: async ({ where }: { where: { AND?: Array<{ type?: { in: string[] }; enabled?: boolean }> } }) =>
        where.AND?.[1]!.type!.in.includes("tools-x") && (state.enabled || where.AND[1]!.enabled !== true) ? [{ id: "srv-x", type: "tools-x" }] : [],
    },
    userMcpConnection: { findFirst: saved, findMany: async () => (db.saved ? [{ mcpServerId: "srv-x", mcpServer: { type: "tools-x" } }] : []) },
    agentMcpConnection: { findFirst: saved, findMany: async () => [] },
    subagentMcpConnection: { findFirst: saved },
    globalMcpCredentials: { findFirst: saved },
  },
}));
const plane = vi.hoisted(() => ({ obtain: vi.fn(async () => "sealed"), health: vi.fn(), tools: vi.fn() }));
vi.mock("./data-plane.js", async () => ({
  DataPlaneError: class extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) { super(message); }
  },
  TypedKeyBox: {},
  connectionActor: async () => ({}),
  obtainConnectorCredential: plane.obtain,
  connectionHealth: plane.health,
  connectionTools: plane.tools,
}));
const runner = vi.hoisted(() => ({ callTool: vi.fn(async () => ({ content: "ok" })), listToolsForUser: vi.fn(async () => ({ tools: [{ name: "find" }] })) }));
vi.mock("../mcp/runner.js", () => ({ ...runner, prepareDispatch: vi.fn() }));

const { loadEffectiveCredentials } = await import("./credentials-loader.js");
const { sealTypedConnector } = await import("./connector-credentials.js");
const { availabilityForServerIds, availableServerTypes } = await import("./connector-availability.js");
const { isUsableInOrg, isVisibleInOrg } = await import("./connector-visibility.js");
const { getCredentialFieldsByServerType } = await import("../mcp/connector-definitions.js");
const { storedConnectionHealth, storedConnectionTools } = await import("./mcp-connection-relay.js");

beforeEach(() => {
  vi.clearAllMocks();
  state.configured = true;
  state.enabled = true;
  state.check = "ping";
  db.orgId = "org-1";
  db.saved = false;
});

describe("a connector the deployment configures", () => {
  it("runs on the deployment's settings, whatever a subagent, agent, person or org saved", async () => {
    const env = { source: "global", connectionId: "env:tools-x", credentials: CREDS, isUserOwned: false };
    expect(await loadEffectiveCredentials("u1", "tools-x")).toEqual(env);
    db.saved = true;
    expect(await loadEffectiveCredentials("u1", "tools-x")).toEqual(env);
    expect(await loadEffectiveCredentials("u1", "tools-x", "agent", "prod", "org-1", "sub-1")).toEqual(env);
  });

  it("has no credentials when it isn't configured, or not for the agent's org", async () => {
    db.saved = true;
    expect(await loadEffectiveCredentials("u1", "tools-x", "agent", undefined, "org-2", "sub-1")).toBeNull();
    db.orgId = "org-2";
    expect(await loadEffectiveCredentials("u1", "tools-x")).toBeNull();
    db.orgId = "org-1";
    state.configured = false;
    expect(await loadEffectiveCredentials("u1", "tools-x", "agent", undefined, "org-1", "sub-1")).toBeNull();
  });

  it("is listed only in the orgs it is configured for", async () => {
    const server = { type: "tools-x", enabled: true, custom: null };
    expect([isVisibleInOrg(server, "org-1"), isUsableInOrg(server, "org-1")]).toEqual([true, true]);
    for (const org of ["org-2", null]) expect([isVisibleInOrg(server, org), isUsableInOrg(server, org)]).toEqual([false, false]);
    expect(isVisibleInOrg({ ...server, type: "grafana" }, "org-2")).toBe(true);
    expect(Object.keys(await getCredentialFieldsByServerType(null))).toEqual(["grafana"]);
  });

  it("counts as available to everyone in the org while it is on", async () => {
    expect((await availabilityForServerIds("u1", ["srv-x"])).org).toEqual(new Set(["srv-x"]));
    expect(await availableServerTypes("u1", ["tools-x"])).toEqual(new Set(["tools-x"]));
    expect((await availabilityForServerIds("u1", ["srv-x"], { agentOrgId: "org-2" })).org).toEqual(new Set());
    db.saved = true;
    // A row saved while it was on doesn't make it available once it is off.
    expect(await availableServerTypes("u1", ["tools-x"], { agentOrgId: "org-2" })).toEqual(new Set());
    db.saved = false;
    state.enabled = false;
    expect((await availabilityForServerIds("u1", ["srv-x"])).org).toEqual(new Set());
  });

  it("is connected without credentials, and only where it is configured", async () => {
    const connect = (orgId: string, box?: object) =>
      sealTypedConnector({ actorUserId: "u1", ref: { kind: "global", orgId, mcpServerId: "srv-x" }, server: { type: "tools-x", name: "Tools X" }, box: box as never });
    await expect(connect("org-1", { keyId: "k" })).rejects.toMatchObject({ status: 400, message: "Tools X takes no credentials" });
    await expect(connect("org-2")).rejects.toMatchObject({ status: 400, message: "Tools X isn't configured in this deployment" });
    expect(plane.obtain).not.toHaveBeenCalled();
    expect(await connect("org-1")).toEqual({ encryptedCreds: "sealed" });
  });

  it("is checked and listed on the deployment's settings, not on the saved row", async () => {
    const conn = { sessionUserId: "agent:ag-1:default", serverType: "tools-x", owner: "user", sealed: { scope: { org: "org-1", user: "u", path: "p" }, handle: "cred", ciphertext: "ct" } } as never;
    expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: true });
    expect(runner.callTool).toHaveBeenCalledWith("u1", "tools-x", CREDS, "ping", {}, undefined);
    expect(await storedConnectionTools("u1", conn, { deviceSignature: "s" })).toEqual([{ name: "find" }]);
    runner.callTool.mockRejectedValueOnce(new Error("HTTP 503"));
    expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: false, message: "HTTP 503" });
    state.check = "__list_tools__";
    expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: true });
    runner.listToolsForUser.mockResolvedValueOnce({ tools: [] });
    expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: false, message: "it has no tools" });
    expect(runner.listToolsForUser).toHaveBeenLastCalledWith("u1", "tools-x", "tools-x", CREDS, undefined, { fresh: true });
    state.configured = false;
    expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: false, message: "tools-x isn't configured in this deployment" });
    await expect(storedConnectionTools("u1", conn, { deviceSignature: "s" })).rejects.toMatchObject({ status: 400 });
    expect(plane.health).not.toHaveBeenCalled();
    expect(plane.tools).not.toHaveBeenCalled();
  });
});
