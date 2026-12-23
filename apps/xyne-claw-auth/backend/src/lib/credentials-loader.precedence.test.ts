import { beforeEach, describe, expect, it, vi } from "vitest";

// Which connection a run resolves to: the runner's own first, then the subagent's
// pin, then the agent's shared one, then the org's global row — unless the call
// names a server explicitly (an instance, a subagent's routing, a non-overridable pin).

const state = vi.hoisted(() => ({
  userConn: null as null | Record<string, unknown>,
  subRow: null as null | Record<string, unknown>,
  instanceMap: null as null | Record<string, string>,
  agentConnBySlug: {} as Record<string, Record<string, unknown>>,
  globalRow: null as null | Record<string, unknown>,
  sealedIds: null as null | Set<string>,
  serverEnabled: true,
}));

vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("./errors.js", () => ({ errMsg: (e: unknown) => String(e) }));
vi.mock("./oauth-server-types.js", () => ({ OAUTH_SERVER_TYPES: new Set<string>() }));
vi.mock("../routes/oauth-token.js", () => ({ isOAuthConnector: (_type: string, isOauth?: boolean) => isOauth === true }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => null) }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn(async () => null), clawAgentIdForSlug: vi.fn(async () => null) }));
vi.mock("./mcp-credential-vault.js", () => ({
  sealedMcpCredential: vi.fn(async (ref: { kind: string }, row: { id: string }) =>
    !state.sealedIds || state.sealedIds.has(row.id)
      ? { scope: { org: "org-1", user: "u", path: `creds/mcp/${ref.kind}/${row.id}` }, handle: `cred-${row.id}`, ciphertext: `ct-${row.id}` }
      : null,
  ),
}));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    userMcpConnection: { findFirst: vi.fn(async () => state.userConn) },
    subagentMcpConnection: { findFirst: vi.fn(async () => state.subRow) },
    subagentDefinition: { findFirst: vi.fn(async () => (state.instanceMap ? { mcpInstanceMap: state.instanceMap } : null)) },
    agentMcpConnection: {
      findFirst: vi.fn(async (args: { where: { slug?: string } }) =>
        args.where.slug ? (state.agentConnBySlug[args.where.slug] ?? null) : (Object.values(state.agentConnBySlug)[0] ?? null),
      ),
    },
    mcpServer: { findUnique: vi.fn(async () => ({ id: "srv-1", type: "grafana", isOauth: false, enabled: state.serverEnabled })) },
    globalMcpCredentials: { findFirst: vi.fn(async () => state.globalRow) },
  },
}));

const { loadEffectiveCredentials } = await import("./credentials-loader.js");

const SERVER = "grafana";
const AGENT = "ops-agent";
const SUB_ID = "sub-1";
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, mcpServerId: "srv-1", encryptedCreds: "ct", iv: null, authTag: null, ...extra });

beforeEach(() => {
  state.userConn = null;
  state.subRow = null;
  state.instanceMap = null;
  state.agentConnBySlug = {};
  state.globalRow = null;
  state.sealedIds = null;
  state.serverEnabled = true;
});

describe("loadEffectiveCredentials — runner's own connection first", () => {
  it("uses only the run's own Spaces access for Spaces, never a stored connection", async () => {
    state.userConn = row("user-conn");
    state.subRow = row("sub-conn", { subagentDefinitionId: SUB_ID, slug: "default", nonOverridable: true });
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };
    state.globalRow = row("global", { orgId: "org-1" });

    expect(await loadEffectiveCredentials("user-1", "xyne-spaces", AGENT, undefined, "org-1", undefined, SUB_ID)).toBeNull();
  });

  it("uses the runner's own connection over the agent's pinned one", async () => {
    state.userConn = row("user-conn");
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");

    expect(res).toMatchObject({ source: "user", connectionId: "user-conn", isUserOwned: true, sealed: { handle: "cred-user-conn" } });
    expect(res!.instance).toBeUndefined();
  });

  it("falls back to the agent's pinned connection when the runner has none", async () => {
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");

    expect(res).toMatchObject({ source: "agent", connectionId: "agent-conn", instance: "default", isUserOwned: false });
  });

  it("falls back to the agent's pinned connection when the runner's row is not vault-sealed", async () => {
    state.userConn = row("user-conn");
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };
    state.sealedIds = new Set(["agent-conn"]);

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");

    expect(res).toMatchObject({ source: "agent", connectionId: "agent-conn" });
  });

  it("uses the agent instance the caller names over the runner's own connection", async () => {
    state.userConn = row("user-conn");
    state.agentConnBySlug = {
      default: row("agent-default", { agentId: "a-1", slug: "default" }),
      prod: row("agent-prod", { agentId: "a-1", slug: "prod" }),
    };

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, "prod", "org-1");

    expect(res).toMatchObject({ source: "agent", connectionId: "agent-prod", instance: "prod" });
  });

  it("treats an instanceSlug of 'default' as unnamed: the runner's own connection still wins", async () => {
    state.userConn = row("user-conn");
    state.agentConnBySlug = { default: row("agent-default", { agentId: "a-1", slug: "default" }) };

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, "default", "org-1");

    expect(res).toMatchObject({ source: "user", connectionId: "user-conn" });
  });

  it("uses the agent instance a subagent's mcpInstanceMap routes to over the runner's own", async () => {
    state.userConn = row("user-conn");
    state.instanceMap = { [SERVER]: "prod" };
    state.agentConnBySlug = {
      default: row("agent-default", { agentId: "a-1", slug: "default" }),
      prod: row("agent-prod", { agentId: "a-1", slug: "prod" }),
    };

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1", SUB_ID);

    expect(res).toMatchObject({ source: "agent", connectionId: "agent-prod", instance: "prod", viaSubagent: SUB_ID });
  });

  it("uses a subagent's own pin over the runner's own connection, soft or not", async () => {
    state.userConn = row("user-conn");
    for (const nonOverridable of [true, false]) {
      state.subRow = row("sub-conn", { subagentDefinitionId: SUB_ID, slug: "default", nonOverridable });
      const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1", SUB_ID);
      expect(res).toMatchObject({ source: "subagent", connectionId: "sub-conn", viaSubagent: SUB_ID });
    }
  });

  it("falls back to the org's global row with no user or agent connection", async () => {
    state.globalRow = row("global-1", { orgId: "org-1" });

    const res = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");

    expect(res).toMatchObject({ source: "global", connectionId: "global:srv-1:org-1" });
  });

  it("gives a different listing identity when the source changes, so cached tools are not reused", async () => {
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };
    const shared = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");
    state.userConn = row("user-conn");
    const own = await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1");

    expect(own!.connectionId).not.toBe(shared!.connectionId);
    // The run's tool-list cache and data-plane session key on the sealed ciphertext.
    expect(own!.sealed!.ciphertext).not.toBe(shared!.sealed!.ciphertext);
  });

  it("resolves nothing for a connector an admin switched off, whatever rows exist", async () => {
    state.serverEnabled = false;
    state.userConn = row("user-conn");
    state.agentConnBySlug = { default: row("agent-conn", { agentId: "a-1", slug: "default" }) };
    state.globalRow = row("global-1", { orgId: "org-1" });

    expect(await loadEffectiveCredentials("user-1", SERVER, AGENT, undefined, "org-1")).toBeNull();
  });
});
