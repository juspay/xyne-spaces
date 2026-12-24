import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SealedMcpCredential } from "../lib/mcp-credential-vault.js";

/**
 * A run's listing of stored connections, with a data plane that lists only what the run's agent may
 * use: a connection no org admin granted it is refused by name (credential-not-granted).
 */

const state = vi.hoisted(() => ({
  /** Connections the run may use, by credential path; the others are refused. */
  granted: new Set<string>(),
  /** What the data plane says instead of listing, by credential path. */
  failing: new Map<string, string>(),
  /** Runs whose agent isn't granted anything. */
  notGrantedRuns: new Set<string>(),
  asked: [] as string[],
  subagentConnections: [] as Array<{ serverType: string }>,
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ exists: async () => 0 }) } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../tool-sync.js", () => ({ recordServerTools: vi.fn(async () => undefined) }));
vi.mock("../lib/mcp-tool-name-index.js", () => ({ recordKnownMcpTools: vi.fn(async () => undefined), loadKnownMcpTools: async () => new Map() }));
vi.mock("../lib/mcp-connection-relay.js", () => ({ connectionTarget: async () => ({ connector: {}, session: {} }) }));
vi.mock("../mcp/connector-definitions.js", () => ({
  resolveConnectorDefinitionForUser: async () => ({ transport: "http" }),
  effectiveWriteTools: () => [],
  isWriteTool: () => false,
}));
vi.mock("./webhook.js", () => ({ getSession: async () => null }));
vi.mock("../lib/connector-visibility.js", () => ({ userOrgId: async () => "org-1" }));
vi.mock("../lib/connector-availability.js", () => ({ orgCredentialsFallBack: () => true }));
vi.mock("../lib/connector-access.js", () => ({
  visibleConnectors: async () => [],
  // The servers with a connection that didn't reach the listing.
  findUnresolvedConfiguredServers: async (a: { resolvedServerTypes: Set<string>; credentialedServerTypes: Set<string> }) =>
    [...a.credentialedServerTypes].filter((type) => !a.resolvedServerTypes.has(type)).map((serverType) => ({ serverType, reason: "unavailable" })),
}));
vi.mock("../lib/subagent-mcp-listing.js", () => ({
  loadSubagentMcpListingEntries: async ({ existingServerTypes }: { existingServerTypes: Set<string> }) =>
    state.subagentConnections.filter((c) => !existingServerTypes.has(c.serverType)),
}));

const sealed = (path: string): SealedMcpCredential => ({ scope: { org: "org-1", user: "org", path }, handle: `h:${path}`, ciphertext: `sealed ${path}` });
const orgRow = (serverType: string) => `creds/mcp/global/${serverType}`;
vi.mock("../lib/credentials-loader.js", () => ({
  loadEffectiveCredentials: async (_user: string, serverType: string) => ({ credentials: {}, sealed: sealed(orgRow(serverType)), source: "global", isUserOwned: false }),
  isConnectorSwitchedOff: async () => false,
  isPrivateUserCredential: () => false,
}));

vi.mock("../lib/data-plane.js", () => ({
  CREDENTIAL_NOT_GRANTED: "credential-not-granted",
  dataPlaneRunFor: async () => "run-1",
  listRunCredential: async () => undefined,
  runTools: async (session: string, entries: Array<{ key: string; credential: { path: string } }>) =>
    new Map(entries.map(({ key, credential: { path } }) => {
      state.asked.push(path);
      const failure = state.failing.get(path) ?? (state.granted.has(path) && !state.notGrantedRuns.has(session) ? undefined : "credential-not-granted");
      return [key, failure ? { error: failure } : [{ name: "list_items", description: "", inputSchema: {} }]];
    })),
}));

const servers = ["alerts", "tickets"].map((type) => ({ id: type, type, name: type, isOauth: false, enabled: true }));
const agent = { id: "agent-1", slug: "helper", orgId: "org-1", delegationTier: "standard", kbScope: "COLLECTIONS", _count: { collections: 0 }, config: { tools: { subagents: ["oncall"] } } };
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: async () => ({ orgId: "org-1" }) },
    agent: { findUnique: async () => agent, findFirst: async () => null },
    userMcpConnection: { findMany: async () => [] },
    agentMcpConnection: { findMany: async () => [] },
    mcpServer: { findMany: async () => servers, findUnique: async () => null },
    subagentDefinition: { findMany: async () => [{ name: "oncall", tools: { direct: ["alerts__list_items", "tickets__list_items"] } }] },
  },
}));

const { ConnectionNotGrantedError, listSessionMcpTools, listStoredForRun } = await import("./mcp.js");
const { clearToolListCache } = await import("../mcp/runner.js");

const list = async () => {
  const { data, unresolvedConfigured } = await listSessionMcpTools({ userId: "u1", sessionId: "s1", agentSlug: "helper" });
  return {
    stored: data.filter((s) => servers.some((server) => server.type === s.serverType)).map((s) => ({ type: s.serverType, tools: s.tools.length, subagent: s.sourceSubagent?.name })),
    unavailable: (unresolvedConfigured ?? []).map((u) => u.serverType),
  };
};

beforeEach(() => {
  clearToolListCache();
  state.granted = new Set([orgRow("alerts"), orgRow("tickets")]);
  state.failing = new Map();
  state.notGrantedRuns = new Set();
  state.asked = [];
  state.subagentConnections = [];
});

describe("a stored connection's listing", () => {
  const ask = (run = "s1", agentSlug = "helper") => listStoredForRun(run, "u1", "alerts", "alerts", sealed(orgRow("alerts")), agentSlug, undefined);

  it("is asked for again after one that wasn't granted, and lists once it is", async () => {
    state.granted = new Set();
    await expect(ask()).rejects.toBeInstanceOf(ConnectionNotGrantedError);
    state.granted = new Set([orgRow("alerts")]);
    expect((await ask()).tools).toHaveLength(1);
    expect(state.asked).toHaveLength(2);
  });

  it("is refused to every run of an agent that isn't granted it", async () => {
    state.granted = new Set();
    const both = await Promise.allSettled([ask(), ask()]);
    expect(both.map((r) => r.status === "rejected" && r.reason instanceof ConnectionNotGrantedError)).toEqual([true, true]);
  });

  it("isn't refused for another agent's sake: a granted agent that waited on other agents' answers still gets its own", async () => {
    state.notGrantedRuns = new Set(["s2", "s3"]);
    const [other, third, granted] = await Promise.allSettled([ask("s2", "other"), ask("s3", "third"), ask()]);
    expect([other!.status, third!.status]).toEqual(["rejected", "rejected"]);
    expect(granted).toMatchObject({ status: "fulfilled", value: { tools: [{ name: "list_items" }] } });
  });

  it("is skipped for a while after any other failure", async () => {
    state.failing = new Map([[orgRow("alerts"), "timed out"]]);
    await expect(ask()).rejects.toThrow("alerts: timed out");
    state.failing = new Map();
    await expect(ask()).rejects.toThrow(/skipped/);
    expect(state.asked).toHaveLength(1);
  });
});

describe("a run's tool listing", () => {
  it("lists the org's connections granted to the agent", async () => {
    expect(await list()).toEqual({ stored: [{ type: "alerts", tools: 1 }, { type: "tickets", tools: 1 }], unavailable: [] });
  });

  it("reports a server that isn't granted as unavailable, and still lists the others", async () => {
    state.granted = new Set([orgRow("tickets")]);
    expect(await list()).toEqual({ stored: [{ type: "tickets", tools: 1 }], unavailable: ["alerts"] });
  });

  const own = (serverType: string) => ({ serverType, serverName: serverType, instanceSlug: "default", subagentDefinitionId: "sub-1", subagentName: "oncall", sealed: sealed(`creds/mcp/subagent/${serverType}`) });

  it("lists a subagent's own connection where the org's isn't granted", async () => {
    state.subagentConnections = [own("alerts"), own("tickets")];
    state.granted = new Set([orgRow("tickets"), "creds/mcp/subagent/alerts"]);
    expect(await list()).toEqual({ stored: [{ type: "tickets", tools: 1 }, { type: "alerts", tools: 1, subagent: "oncall" }], unavailable: [] });
    expect(state.asked).not.toContain("creds/mcp/subagent/tickets");
  });

  it("lists neither when neither is granted", async () => {
    state.subagentConnections = [own("alerts")];
    state.granted = new Set([orgRow("tickets")]);
    expect(await list()).toEqual({ stored: [{ type: "tickets", tools: 1 }], unavailable: ["alerts"] });
  });

  it("keeps the org's connection where it fails for another reason", async () => {
    state.subagentConnections = [own("alerts")];
    state.granted.add("creds/mcp/subagent/alerts");
    state.failing = new Map([[orgRow("alerts"), "timed out"]]);
    expect(await list()).toEqual({ stored: [{ type: "tickets", tools: 1 }], unavailable: ["alerts"] });
  });
});
