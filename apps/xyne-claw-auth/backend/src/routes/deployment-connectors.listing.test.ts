/** A run's tool list, and the runtime's connection check, with a connector the deployment turns on for org-1. */
import type { Request, Response } from "express";
import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ orgOf: { u1: "org-1", u2: "org-2" } as Record<string, string>, subagentRow: false }));
const creds = { baseUrl: "https://tools.example" };
vi.mock("../mcp/extra-connectors.js", () => {
  const envCredentials = (type: string, orgId?: string | null) =>
    !["always-x", "pick-x"].includes(type) ? undefined : orgId === "org-1" ? { connectionId: `env:${type}`, credentials: creds } : null;
  return {
    EXTRA_CONNECTORS: { sharedToolListTypes: [], platformInternalTypes: [], globalConnectors: [{ serverType: "always-x", available: (orgId?: string | null) => !!envCredentials("always-x", orgId) }], envCredentials },
  };
});
vi.mock("../mcp/static-adapters.js", async (original) => {
  const { STATIC_ADAPTERS } = await original<typeof import("../mcp/static-adapters.js")>();
  return { STATIC_ADAPTERS: { ...STATIC_ADAPTERS, "always-x": { type: "always-x", transport: "http", credentialFields: [] } } };
});
vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null }) } }));
vi.mock("./webhook.js", () => ({ getSession: async () => null }));
vi.mock("../lib/spaces-db.js", async (original) => ({ ...(await original<object>()), spacesDbAvailable: () => false }));
vi.mock("../lib/mcp-tool-name-index.js", () => ({ loadKnownMcpTools: async () => new Map() }));
vi.mock("../mcp/connector-definitions.js", async (original) => ({ ...(await original<object>()), resolveConnectorDefinitionForUser: async () => ({}) }));
vi.mock("../lib/subagent-mcp-listing.js", () => ({
  loadSubagentMcpListingEntries: async () =>
    db.subagentRow ? [{ serverType: "pick-x", serverName: "Pick X", sealed: {}, instanceSlug: "default", subagentDefinitionId: "sd-1", subagentName: "triage" }] : [],
}));
const list = vi.hoisted(() => vi.fn(async (_u: string, serverType: string, serverName: string, _c: unknown) => ({ serverType, serverName, tools: [{ name: "find" }], writeTools: [] })));
vi.mock("../mcp/runner.js", async (original) => ({ ...(await original<object>()), listToolsForUser: list }));
vi.mock("../db.js", () => {
  const none = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null };
  const server = (type: string) => ({ id: `srv-${type}`, type, name: type, enabled: true, isOauth: false, custom: null });
  return {
    prisma: new Proxy({
      user: { findUnique: async ({ where }: { where: { id: string } }) => (db.orgOf[where.id] ? { orgId: db.orgOf[where.id] } : null) },
      agent: { ...none, findUnique: async () => ({ id: "ag-1", slug: "helper", orgId: "org-1", delegationTier: "orchestrator", config: null, kbScope: null, _count: { collections: 0 } }) },
      mcpServer: {
        ...none,
        findUnique: async ({ where }: { where: { type: string } }) => (where.type.endsWith("-x") ? server(where.type) : null),
        findMany: async ({ where }: { where: { type?: { in: string[] }; AND?: Array<{ type?: { in: string[] } }> } }) => (where.type?.in ?? where.AND?.[1]?.type?.in ?? []).map(server),
      },
    } as Record<string, unknown>, { get: (tables, name) => tables[name as string] ?? none }),
  };
});

const { listSessionMcpTools } = await import("./mcp.js");
const { connectorsInternalRouter } = await import("./connectors-internal.js");
const { runAs } = await import("../acl/principal.js");
const listed = async (userId: string) =>
  (await listSessionMcpTools({ userId, sessionId: "s1", agentSlug: "helper" })).data.map((s) => s.serverType).filter((t) => t.endsWith("-x"));

beforeEach(() => {
  list.mockClear();
  db.subagentRow = false;
});

it("lists a connector that is on for everyone, only in an org it is configured for", async () => {
  expect(await listed("u1")).toEqual(["always-x"]);
  expect(list).toHaveBeenCalledWith("u1", "always-x", "always-x", creds, "helper", expect.objectContaining({ agentOrgId: "org-1" }));
  expect(await listed("u2")).toEqual([]);
});

it("lists one only a subagent uses with the deployment's settings, and not in another org", async () => {
  db.subagentRow = true;
  expect(await listed("u1")).toEqual(["always-x", "pick-x"]);
  expect(list).toHaveBeenCalledWith("u1", "pick-x", "Pick X", creds, "helper", expect.anything());
  expect(await listed("u2")).toEqual([]);
});

it("tells a run the agent owns what its own org has", async () => {
  const available = (orgId: string) =>
    new Promise<unknown>((resolve, reject) => {
      const req = { method: "POST", url: "/available", headers: {}, body: { serverTypes: ["always-x"] }, session: { userId: "agent", sessionId: "s1", agentSlug: "helper" } };
      const run = { kind: "run", userId: "agent", ids: ["agent"], sessionId: "s1", agentSlug: "helper", orgId } as const;
      void runAs(run, async () => connectorsInternalRouter(req as unknown as Request, { json: resolve } as unknown as Response, reject));
    });
  expect(await available("org-1")).toMatchObject({ connected: ["always-x"], existing: ["always-x"] });
  expect(await available("org-2")).toMatchObject({ connected: [], existing: [] });
});
