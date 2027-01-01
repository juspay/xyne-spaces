/**
 * Saving a typed connector credential, on each route that has it: the browser is told the row's
 * scope, the data plane seals for that same scope, and the row keeps only the ciphertext.
 */
import type { NextFunction, Request, Response, Router } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ obtain: vi.fn(), upsert: vi.fn(), pinned: vi.fn() }));
const server = { id: "srv-1", type: "asana", name: "Asana", enabled: true, isOauth: false, custom: null };
const servers: Record<string, unknown> = {
  "org2-crm": { ...server, id: "srv-2", type: "org2-crm", custom: { orgId: "org-2", status: "approved" } },
  "org1-crm": { ...server, id: "srv-3", type: "org1-crm", custom: { orgId: "org-1", status: "pending" } },
};
const pass = vi.hoisted(() => (_req: unknown, _res: unknown, next: () => void) => next());

vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => pass }));
vi.mock("../middleware/agent-acl.js", async (original) => {
  const withAgent = (req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { agentContext: unknown }).agentContext = { agent: { id: "ag-1", slug: "helper", orgId: "org-1" } };
    next();
  };
  return {
    ...(await original<object>()),
    requireAgentAdmin: pass,
    requireAgentOwnerOrAdmin: withAgent,
    requireAgentOwnerContributorOrAdmin: withAgent,
  };
});
vi.mock("../db.js", () => {
  const rows = { findMany: m.pinned, upsert: m.upsert, findFirst: async () => null, create: m.upsert };
  return {
    prisma: {
      user: { findUnique: async () => ({ orgId: "org-1" }) },
      agent: { findUnique: async () => ({ orgId: "org-1" }) },
      subagentDefinition: { findUnique: async () => ({ orgId: "org-1" }) },
      organization: { findUnique: async () => ({ id: "org-1" }) },
      mcpServer: { findUnique: async ({ where }: { where: { type?: string } }) => (where.type === "unknown" ? null : servers[where.type ?? ""] ?? server) },
      userMcpConnection: rows,
      agentMcpConnection: rows,
      subagentMcpConnection: rows,
      globalMcpCredentials: rows,
    },
  };
});
vi.mock("../repositories/index.js", async (original) => ({
  ...(await original<object>()),
  subagentDefinitionRepository: { findByName: async () => ({ id: "sd-1", name: "triage", orgId: "org-1" }) },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
// The save of an org's connection asks for it: admin-passkey.routes.test.ts.
vi.mock("../lib/admin-passkey.js", () => ({ requireAdminPasskey: async () => undefined }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: async () => undefined }));
vi.mock("../mcp/runner.js", async (original) => ({ ...(await original<object>()), evictSession: async () => undefined }));
vi.mock("../mcp/connector-definitions.js", async (original) => ({
  ...(await original<object>()),
  resolveConnectorDefinition: async () => ({ credentialFields: [{ name: "token" }], healthCheck: { name: "whoami", params: {} } }),
}));
vi.mock("../lib/data-plane.js", async (original) => ({
  ...(await original<object>()),
  connectionActor: async (userId: string) => ({ orgId: "org-1", userId }),
  credentialIntakeKey: async () => ({ keyId: "k", publicKey: "p" }),
  obtainConnectorCredential: m.obtain,
}));

const { connectionsRouter } = await import("./connections.js");
const { agentsRouter } = await import("./agents.js");
const { default: subagentsRouter } = await import("./subagents.js");
const { adminRouter } = await import("./admin.js");

type Body = Record<string, unknown>;
function call(router: Router, method: string, url: string, body: Body = {}, headers: Record<string, string> = {}): Promise<{ status: number; body: Body }> {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, path: url.split("?")[0], query: Object.fromEntries(new URL(url, "http://x").searchParams), params: {}, body, headers: { "x-user-id": "user-1", "x-org-id": "org-1", ...headers } };
    const res = { statusCode: 200, setHeader: () => res, status(c: number) { res.statusCode = c; return res; }, json(b: Body) { resolve({ status: res.statusCode, body: b }); return res; } };
    router(req as unknown as Request, res as unknown as Response, (err?: unknown) => reject(err ?? new Error(`no route ${method} ${url}`)));
  });
}

const box = { keyId: "k", epk: "e", sealed: "s", deviceSignature: "sig" };
const routes = [
  { name: "a person's", router: connectionsRouter, url: "/user-1/connections", ask: "mcpServerId=srv-1", save: "POST", body: { mcpServerId: "srv-1" }, agent: undefined, path: "creds/mcp/user/srv-1" },
  { name: "an agent's", router: agentsRouter, url: "/helper/mcp/connections", ask: "mcpServerType=asana&slug=eu", save: "POST", body: { mcpServerType: "asana", slug: "eu" }, agent: "ag-1", path: "creds/mcp/agent/srv-1/eu" },
  { name: "a subagent's", router: subagentsRouter, url: "/triage/mcp/connections", ask: "mcpServerType=asana&slug=eu", save: "POST", body: { mcpServerType: "asana", slug: "eu" }, agent: "sd-1", path: "creds/mcp/subagent/srv-1/eu" },
  { name: "an org's", router: adminRouter, url: "/mcp-servers/asana/global-credentials", ask: "", save: "PUT", body: {}, agent: undefined, path: "creds/mcp/global/srv-1" },
];

beforeEach(() => {
  m.obtain.mockReset().mockResolvedValue("ct-new");
  m.upsert.mockReset().mockResolvedValue({ id: "row-1" });
  m.pinned.mockReset().mockResolvedValue([]);
});

it.each(["http://example.com", "invalid"])("reports the public HTTPS requirement for agent baseUrl %s", async (baseUrl) => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const result = await call(agentsRouter, "POST", "/helper/provider-credentials", { provider: "claude", baseUrl });
    expect(result).toEqual({ status: 400, body: { success: false, error: "baseUrl must be a public https endpoint" } });
  } finally {
    vi.unstubAllEnvs();
  }
});

describe.each(routes)("$name connection", ({ router, url, ask, save, body, agent, path }) => {
  it("is sealed for the scope the browser was told, and stored as ciphertext", async () => {
    const intake = (await call(router, "GET", `${url}/intake?${ask}`)).body["data"] as Body;
    expect(intake).toMatchObject({ org: "org-1", path, kind: "mcp:asana" });
    expect(intake["agent"]).toBe(agent);

    expect((await call(router, save, url, { ...body, box })).status).toBeLessThan(300);
    expect(m.obtain.mock.calls[0]![1]).toMatchObject({ org: intake["org"], user: intake["user"], path });
    expect(m.obtain.mock.calls[0]![1].agent).toBe(agent);
    const written = m.upsert.mock.calls[0]![0] as { where?: Body; create?: Body; update?: Body; data?: Body };
    if (path.startsWith("creds/mcp/global/")) {
      expect(written.where).toEqual({ mcpServerId_orgId: { mcpServerId: "srv-1", orgId: "org-1" } });
      expect(written.create).toMatchObject({ mcpServerId: "srv-1", orgId: "org-1" });
    }
    for (const row of written.data ? [written.data] : [written.create, written.update]) {
      expect(row).toMatchObject({ encryptedCreds: "ct-new", iv: null, authTag: null });
    }
  });

  it("is not written when the data plane refuses it", async () => {
    m.obtain.mockRejectedValue(new Error("refused"));
    await call(router, save, url, { ...body, box }).catch(() => undefined);
    expect(m.upsert).not.toHaveBeenCalled();
  });
});

it.each(routes.slice(0, 3))("lists $name connections without Spaces", async ({ router, url }) => {
  await call(router, "GET", url);
  expect(m.pinned.mock.calls[0]![0]).toMatchObject({ where: { mcpServer: { type: { notIn: ["xyne-spaces", "xyne-spaces-app-tools"] } } } });
});

describe.each(routes.slice(1, 3))("$name connection to a connector outside the org", ({ router, url }) => {
  const answers = (type: string) => Promise.all([
    call(router, "GET", `${url}/intake?mcpServerType=${type}`),
    call(router, "POST", url, { mcpServerType: type, box }),
    call(router, "DELETE", `${url}/${type}/default`),
    ...(router === agentsRouter ? [call(router, "GET", `${url}/${type}/default/health`, {}, { "x-claw-device-signature": "sig" })] : []),
  ].map((answer) => answer.catch((err: { status?: number; message?: string }) => ({ status: err.status, body: { error: err.message } }))));

  it("answers as for a type that doesn't exist", async () => {
    const said = JSON.stringify(await answers("org2-crm")).replaceAll("org2-crm", "unknown");
    expect(JSON.parse(said)).toEqual(await answers("unknown"));
    expect((await answers("org2-crm")).map((a) => a.status)).toEqual((await answers("org2-crm")).map(() => 404));
    expect(m.obtain).not.toHaveBeenCalled();
  });

  it("still opens for the org's own pending connector", async () => {
    expect((await call(router, "GET", `${url}/intake?mcpServerType=org1-crm`)).status).toBe(200);
  });
});
