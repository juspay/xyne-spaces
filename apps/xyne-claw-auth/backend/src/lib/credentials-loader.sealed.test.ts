import { beforeEach, describe, expect, it, vi } from "vitest";

// A stored row always comes back by handle, never opened: claw-auth never opens a person's
// MCP connection. google/microsoft resolve to the user's own row; a row still on claw-auth's
// key resolves to nothing; global rows come only from the caller's org.

const state = vi.hoisted(() => ({
  userConn: null as null | Record<string, unknown>,
  globalRows: [] as Array<Record<string, unknown>>,
  vaultSealed: true,
  globalWhere: [] as unknown[],
  serverIsOauth: false,
}));

vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("./oauth-server-types.js", () => ({ OAUTH_SERVER_TYPES: new Set(["google"]) }));
vi.mock("../routes/oauth-token.js", () => ({ isOAuthConnector: (type: string, isOauth?: boolean) => isOauth === true || type === "google" }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => null) }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: vi.fn(async () => null), clawAgentIdForSlug: vi.fn(async () => null) }));
vi.mock("./mcp-credential-vault.js", () => ({
  sealedMcpCredential: vi.fn(async (ref: { kind: string }, row: { id: string }) =>
    state.vaultSealed ? { scope: { org: "org-1", user: "u", path: `creds/mcp/${ref.kind}/${row.id}` }, handle: `cred-${row.id}`, ciphertext: "ct" } : null,
  ),
}));
vi.mock("../db.js", () => ({
  prisma: {
    userMcpConnection: { findFirst: vi.fn(async () => state.userConn) },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    mcpServer: { findUnique: vi.fn(async (args: { where: { type: string } }) => ({ id: "srv-1", type: args.where.type, isOauth: state.serverIsOauth })) },
    globalMcpCredentials: {
      findFirst: vi.fn(async (args: { where: { orgId: unknown } }) => {
        state.globalWhere.push(args.where);
        return state.globalRows.find((r) => r["orgId"] === args.where.orgId) ?? null;
      }),
    },
  },
}));

const { loadEffectiveCredentials } = await import("./credentials-loader.js");

beforeEach(() => {
  state.userConn = null;
  state.globalRows = [];
  state.vaultSealed = true;
  state.globalWhere = [];
  state.serverIsOauth = false;
});

describe("loadEffectiveCredentials — stored rows by handle", () => {
  it("returns a user row by handle with no credentials in hand", async () => {
    state.userConn = { id: "conn-1", mcpServerId: "srv-1", encryptedCreds: "ct", iv: null, authTag: null };
    const res = await loadEffectiveCredentials("user-1", "github");
    expect(res).toMatchObject({ source: "user", connectionId: "conn-1", credentials: {}, sealed: { handle: "cred-conn-1" } });
  });

  it("resolves google to the user's own row by handle (the data plane refreshes it)", async () => {
    state.userConn = { id: "conn-g", mcpServerId: "srv-g", encryptedCreds: "ct", iv: null, authTag: null };
    const res = await loadEffectiveCredentials("user-1", "google", "some-agent");
    expect(res).toMatchObject({ source: "user", credentials: {}, sealed: { handle: "cred-conn-g" } });
  });

  it("resolves a row still on claw-auth's own key to no connection", async () => {
    state.userConn = { id: "conn-2", mcpServerId: "srv-1", encryptedCreds: "e", iv: "i", authTag: "t" };
    state.vaultSealed = false;
    expect(await loadEffectiveCredentials("user-1", "github")).toBeNull();
  });

  it("takes a global row only from the caller's org", async () => {
    state.globalRows = [{ id: "g-1", orgId: "org-1", mcpServerId: "srv-1", encryptedCreds: "ct", iv: null, authTag: null }];
    const res = await loadEffectiveCredentials("user-1", "github");
    expect(res).toMatchObject({ source: "global", connectionId: "global:srv-1:org-1", sealed: { handle: "cred-g-1" } });
    expect(state.globalWhere).toEqual([{ mcpServerId: "srv-1", orgId: "org-1" }]);
  });

  it("never falls back to the org's row for a connector that uses each person's own login", async () => {
    state.globalRows = [{ id: "g-1", orgId: "org-1", mcpServerId: "srv-1", encryptedCreds: "ct", iv: null, authTag: null }];
    state.serverIsOauth = true;
    expect(await loadEffectiveCredentials("user-1", "notion-remote")).toBeNull();
    expect(state.globalWhere).toEqual([]);
  });
});
