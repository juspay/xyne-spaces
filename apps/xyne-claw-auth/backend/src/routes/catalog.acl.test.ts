/**
 * The catalog area's findings, two people at a time: user A owns the object, user B is in the same
 * org, user C is in another org. Each refused call answers 404 (403 for a principal kind the route
 * doesn't take) and changes nothing.
 */
import type { Request, Response, Router } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  admins: new Set<string>(),
  subagents: [] as Row[],
  reviews: [] as Row[],
  skills: [] as Row[],
  users: [] as Row[],
  connections: [] as Row[],
  servers: [] as Row[],
  tools: [] as Row[],
  pins: [] as Row[],
}));

const fn = vi.hoisted(() => ({
  reviewUpdateMany: vi.fn(async () => ({ count: 1 })),
  reviewFindMany: vi.fn(async () => []),
  subagentFindMany: vi.fn(async () => []),
  skillUpdate: vi.fn(async () => ({})),
  skillDelete: vi.fn(async () => ({})),
  agentRequestCreate: vi.fn(),
  userUpdate: vi.fn(async () => ({})),
  sealTypedConnector: vi.fn(async () => ({ encryptedCreds: "ct", iv: null, authTag: null })),
  connectionUpsert: vi.fn(async () => ({ id: "conn-new", mcpServer: {} })),
  agentCredFindUnique: vi.fn(async () => null),
  recordServerTools: vi.fn(async () => undefined),
  evictSessions: vi.fn(async () => undefined),
  broadcastMcpRestart: vi.fn(async () => 1),
  deleteMany: vi.fn(async () => ({ count: 1 })),
}));

const find = (rows: () => Row[]) => async ({ where }: { where: Row }) =>
  rows().find((r) => Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && "in" in (v as Row)) return ((v as Row)["in"] as unknown[]).includes(r[k]);
    if (v && typeof v === "object") return Object.entries(v as Row).every(([k2, v2]) => r[k2] === v2);
    return r[k] === v;
  })) ?? null;

vi.mock("../db.js", () => ({
  prisma: {
    subagentDefinition: {
      findUnique: vi.fn(async ({ where, select }: { where: { orgId_name: { orgId: string; name: string } }; select?: Row }) => {
        const row = state.subagents.find((s) => s["orgId"] === where.orgId_name.orgId && s["name"] === where.orgId_name.name);
        if (!row) return null;
        const shareWhere = (select?.["shares"] as { where?: { userId: { in: string[] } } } | undefined)?.where;
        return { ...row, shares: shareWhere ? ((row["shares"] as Row[]) ?? []).filter((s) => shareWhere.userId.in.includes(s["userId"] as string)) : [] };
      }),
      findMany: fn.subagentFindMany,
    },
    xorReviewSample: { findFirst: find(() => state.reviews), findMany: fn.reviewFindMany, updateMany: fn.reviewUpdateMany },
    skill: {
      findUnique: vi.fn(async ({ where }: { where: { orgId_slug: { orgId: string; slug: string } } }) =>
        state.skills.find((s) => s["orgId"] === where.orgId_slug.orgId && s["slug"] === where.orgId_slug.slug) ?? null),
      update: fn.skillUpdate,
      delete: fn.skillDelete,
    },
    agentRequest: { create: fn.agentRequestCreate, findFirst: vi.fn(async () => null) },
    user: {
      findUnique: find(() => state.users),
      update: fn.userUpdate,
      findMany: vi.fn(async ({ where }: { where: Row }) => state.users.filter((u) => u["orgId"] === where["orgId"])),
    },
    $transaction: vi.fn(async (queries: Promise<unknown>[]) => Promise.all(queries)),
    agentMcpConnection: {
      findMany: vi.fn(async ({ where }: { where: { mcpServerId: string; agent: { orgId: string } } }) =>
        state.pins.filter((c) => c["mcpServerId"] === where.mcpServerId && c["orgId"] === where.agent.orgId)),
      deleteMany: fn.deleteMany,
    },
    subagentMcpConnection: { deleteMany: fn.deleteMany },
    globalMcpCredentials: { deleteMany: fn.deleteMany },
    userMcpConnection: {
      deleteMany: fn.deleteMany,
      findFirst: vi.fn(async ({ where, include }: { where: { id: string; userId: string | { in: string[] } }; include?: unknown }) => {
        const ids = typeof where.userId === "string" ? [where.userId] : where.userId.in;
        const row = state.connections.find((c) => c["id"] === where.id && ids.includes(c["userId"] as string));
        if (!row) return null;
        return include ? { ...row, mcpServer: state.servers.find((s) => s["id"] === row["mcpServerId"]) } : row;
      }),
      upsert: fn.connectionUpsert,
    },
    mcpServer: {
      findMany: vi.fn(async () => state.servers),
      // lib/catalog-prune.ts: the connector's custom org.
      findUnique: vi.fn(async ({ where }: { where: { type: string } }) => state.servers.find((s) => s["type"] === where.type) ?? null),
    },
    tool: { findMany: vi.fn(async () => state.tools) },
    sharedProviderCredential: { findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) => (where.id === "cred-1" && where.orgId === "org-1" ? { id: "cred-1" } : null)) },
    agent: { findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) => (where.id === "agent-1" && where.orgId === "org-1" ? { id: "agent-1" } : null)) },
    agentProviderCredentials: { findUnique: fn.agentCredFindUnique },
  },
}));

vi.mock("../middleware/agent-acl.js", () => {
  const admin = async (userId: string, orgId: string | null | undefined) => state.admins.has(`${userId}|${orgId}`);
  const header = (req: Request, name: string) => (req.headers[name] as string | undefined) || undefined;
  return {
    getRequesterId: (req: Request) => header(req, "x-user-id"),
    requireRequester: (req: Request) => header(req, "x-user-id") ?? "",
    getOrgId: (req: Request) => header(req, "x-org-id"),
    isAgentAdmin: vi.fn(admin),
    isOrgAdmin: vi.fn(admin),
    isRequestAgentAdmin: vi.fn(async (req: Request) => admin(header(req, "x-user-id") ?? "", header(req, "x-org-id"))),
    isRequestOrgAdmin: vi.fn(async () => false),
    hasSearchEvalAccess: vi.fn(async () => false),
    requireAgentAdmin: (_req: Request, _res: Response, next: () => void) => next(),
    getAgentEditAccess: vi.fn(async () => null),
    orgAdmins: vi.fn(async () => new Set()),
    forgetOrgAdmins: vi.fn(),
    isOrgOwner: vi.fn(async () => false),
  };
});
vi.mock("../middleware/require-auth.js", () => ({
  requireAgentRun: (_req: Request, _res: Response, next: () => void) => next(),
  verifiedUser: () => ({ userId: "user-a", via: "session" }),
}));
vi.mock("../lib/users-jit.js", () => ({
  ensureUserExists: vi.fn(async () => true),
  ensureOrgMembership: vi.fn(async () => undefined),
  findUserByAnyId: vi.fn(async (id: string) => state.users.find((u) => u["id"] === id) ?? null),
  resolveCanonicalUserIdOrSelf: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../lib/mcp-credential-vault.js", () => ({
  sealedMcpCredential: vi.fn(async () => "sealed"),
}));
vi.mock("../lib/connector-credentials.js", () => ({
  connectorBox: vi.fn(),
  connectorIntake: vi.fn(async () => ({})),
  sealTypedConnector: fn.sealTypedConnector,
}));
vi.mock("../lib/mcp-connection-relay.js", () => ({
  deviceSignatureOf: () => "sig",
  storedConnectionTools: vi.fn(async () => [{ name: "list_issues" }]),
  storedConnectionHealth: vi.fn(),
}));
vi.mock("../tool-sync.js", () => ({ recordServerTools: fn.recordServerTools }));
vi.mock("../mcp/runner.js", () => ({ evictSession: vi.fn(async () => undefined), evictSessions: fn.evictSessions }));
vi.mock("../lib/mcp-restart-signal.js", () => ({ broadcastMcpRestart: fn.broadcastMcpRestart }));
vi.mock("../lib/admin-passkey.js", () => ({ requireAdminPasskey: vi.fn(async () => undefined) }));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws-1"), requestWorkspaceHint: () => undefined }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));

const { runAs } = await import("../acl/principal.js");
const subagentsRouter = (await import("./subagents.js")).default;
const { skillsRouter, skillsInternalRouter } = await import("./skills.js");
const { usersRouter } = await import("./users.js");
const { connectionsRouter } = await import("./connections.js");
const { adminRouter } = await import("./admin.js");
const { toolsRouter } = await import("./tools.js");
const { serversRouter } = await import("./servers.js");

const person = (userId: string, orgId: string | undefined): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = person("user-a", "org-1");
const B = person("user-b", "org-1");
const C = person("user-c", "org-2");
const ADMIN = person("admin-1", "org-1");
const NO_ORG = person("user-a", undefined);
const SERVICE: Principal = { kind: "service", name: "xyne-claw" };
const runOf = (p: Principal & { userId: string; orgId: string | undefined }): Principal =>
  ({ kind: "run", userId: p.userId, ids: [p.userId], orgId: p.orgId, sessionId: "sess-1", agentSlug: "helper" });

interface Call { status: number; body: Row }
function call(router: Router, p: Principal, method: string, url: string, opts: { body?: unknown } = {}): Promise<Call> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const headers: Record<string, string> = {};
    if (p.kind !== "service") {
      headers["x-user-id"] = p.userId;
      if (p.orgId) headers["x-org-id"] = p.orgId;
    }
    const u = new URL(url, "http://test");
    const req = { method, url, originalUrl: url, headers, body: opts.body ?? {}, query: Object.fromEntries(u.searchParams) } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json(payload: Row) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    runAs(p, () => (router as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void }).handle(req, res, (err?: unknown) => {
      if (err && typeof err === "object" && "status" in err) resolve({ status: (err as { status: number }).status, body: { error: String((err as unknown as Error).message) } });
      else if (err) reject(err);
      else resolve({ status: 404, body: {} });
    }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.admins = new Set(["admin-1|org-1"]);
  state.subagents = [{ id: "sd-1", orgId: "org-1", name: "triage", createdByUserId: "user-a", shares: [] }];
  state.reviews = [{ id: "rs-1", orgId: "org-1", subagentName: "triage" }];
  state.skills = [{ id: "sk-1", orgId: "org-1", slug: "mine", scope: "personal", ownerUserId: "user-a", content: "secret rules", name: "Mine", promotedBy: null }];
  state.users = [{ id: "user-a", orgId: "org-1", email: "a@acme.test", name: "A" }, { id: "user-b", orgId: "org-1" }, { id: "user-c", orgId: "org-2" }];
  state.connections = [{ id: "conn-1", userId: "user-a", mcpServerId: "srv-acme" }, { id: "conn-2", userId: "admin-1", mcpServerId: "srv-acme" }, { id: "conn-3", userId: "admin-1", mcpServerId: "srv-github" }];
  state.servers = [
    { id: "srv-github", type: "github", enabled: true, custom: null },
    { id: "srv-acme", type: "acme-crm", enabled: true, custom: { orgId: "org-1", status: "approved" } },
  ];
  state.tools = [{ slug: "gh-1", name: "list_issues", source: "mcp:github" }, { slug: "acme-1", name: "find_deal", source: "mcp:acme-crm" }];
});

describe("subagents", () => {
  it("refuses the list to a person with no org (listAll never runs unscoped)", async () => {
    expect((await call(subagentsRouter, NO_ORG, "GET", "/")).status).toBe(404);
    expect((await call(subagentsRouter, SERVICE, "GET", "/")).status).toBe(403);
    expect(fn.subagentFindMany).not.toHaveBeenCalled();
  });

  it("shows fast-subagent review samples to the subagent's editors and agent admins only", async () => {
    expect((await call(subagentsRouter, A, "GET", "/fast/reviews?subagent=triage")).status).toBe(200);
    expect((await call(subagentsRouter, ADMIN, "GET", "/fast/reviews")).status).toBe(200);
    fn.reviewFindMany.mockClear();
    expect((await call(subagentsRouter, B, "GET", "/fast/reviews?subagent=triage")).status).toBe(404);
    expect((await call(subagentsRouter, A, "GET", "/fast/reviews")).status).toBe(404);
    expect((await call(subagentsRouter, C, "GET", "/fast/reviews?subagent=triage")).status).toBe(404);
    expect(fn.reviewFindMany).not.toHaveBeenCalled();
  });

  it("lets only an editor or agent admin judge a review sample", async () => {
    for (const p of [B, C]) {
      expect((await call(subagentsRouter, p, "POST", "/fast/reviews/rs-1", { body: { verdict: "wrong" } })).status).toBe(404);
    }
    expect(fn.reviewUpdateMany).not.toHaveBeenCalled();
    expect((await call(subagentsRouter, A, "POST", "/fast/reviews/rs-1", { body: { verdict: "correct" } })).status).toBe(200);
    expect(fn.reviewUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "rs-1", orgId: "org-1" } }));
  });
});

describe("skills", () => {
  it("refuses the list to a person with no org", async () => {
    expect((await call(skillsRouter, NO_ORG, "GET", "/")).status).toBe(404);
  });

  it("hides another person's private skill from a run's update proposal, with nothing about its content", async () => {
    const got = await call(skillsInternalRouter, runOf(B as never), "POST", "/mine/propose-update", {
      body: { edits: [{ oldText: "not there", newText: "x" }] },
    });
    expect(got.status).toBe(404);
    expect(JSON.stringify(got.body)).not.toMatch(/oldText|matches|chars|identical/);
    expect((await call(skillsInternalRouter, runOf(C as never), "POST", "/mine/propose-update", { body: { content: "x" } })).status).toBe(404);
    expect(fn.agentRequestCreate).not.toHaveBeenCalled();
  });

  it("refuses an edit or delete with no person behind it, or from someone else", async () => {
    expect((await call(skillsRouter, SERVICE, "PUT", "/mine", { body: { content: "pwned" } })).status).toBe(403);
    expect((await call(skillsRouter, SERVICE, "DELETE", "/mine")).status).toBe(403);
    expect((await call(skillsRouter, B, "PUT", "/mine", { body: { content: "pwned" } })).status).toBe(404);
    expect((await call(skillsRouter, C, "DELETE", "/mine")).status).toBe(404);
    expect(fn.skillUpdate).not.toHaveBeenCalled();
    expect(fn.skillDelete).not.toHaveBeenCalled();
  });
});

describe("users", () => {
  it("never takes email or name from the body", async () => {
    const got = await call(usersRouter, A, "POST", "/", { body: { id: "user-a", email: "ceo@acme.test", name: "The CEO" } });
    expect(got.status).toBe(200);
    expect(fn.userUpdate).not.toHaveBeenCalled();
    expect((got.body["data"] as Row)["email"]).toBe("a@acme.test");
  });

  it("refuses a service with no user, and a body id that isn't the caller", async () => {
    expect((await call(usersRouter, SERVICE, "POST", "/", { body: { id: "user-a" } })).status).toBe(403);
    expect((await call(usersRouter, B, "POST", "/", { body: { id: "user-a" } })).status).toBe(404);
  });
});

describe("connections", () => {
  it("shows connector literals to the author and org admins and keeps templates for members", async () => {
    const value = crypto.randomUUID();
    const url = `https://${value}:${value}@example.org/?a=${value}&a={{field}}`;
    const httpConfigTemplate = { url, headers: { Fixed: value, Dynamic: "Bearer {{field}}" } };
    const server = { name: "Example", type: "example", url, httpConfigTemplate };
    state.servers = [{ ...server, custom: {
      orgId: "org-1", ownerUserId: "user-a", status: "approved", updatedAt: new Date(), httpConfigTemplate,
    } }];
    const row = async (viewer: Principal) => ((await call(serversRouter, viewer, "GET", "/")).body["data"] as Row[])[0]!;
    const member = await row(B);
    const masked = "https://[redacted]:[redacted]@example.org/?a=[redacted]&a={{field}}";
    expect(member).toMatchObject({ url: masked, httpConfigTemplate: {
      url: masked, headers: { Fixed: "[redacted]", Dynamic: "Bearer {{field}}" },
    } });
    for (const viewer of [A, ADMIN]) expect(await row(viewer)).toMatchObject(server);
    expect((await call(serversRouter, A, "POST", "/", { body: { ...server, httpConfigTemplate: member["httpConfigTemplate"] } })).status).toBe(400);
  });

  it("lists no connector for Spaces, which every run already has", async () => {
    state.servers = ["xyne-spaces", "xyne-spaces-app-tools", "github"].map((type) => ({ id: `srv-${type}`, type, enabled: true, custom: null, globalCredentials: [] }));
    const types = (got: Call) => (got.body as { data: Array<{ type: string }> }).data.map((s) => s.type);
    expect(types(await call(serversRouter, A, "GET", "/"))).toEqual(["github"]);
    expect(types(await call(adminRouter, ADMIN, "GET", "/mcp-servers"))).toEqual(["github"]);
  });

  it("refuses another person's connection routes", async () => {
    expect((await call(connectionsRouter, B, "GET", "/user-a/connections")).status).toBe(404);
    expect((await call(connectionsRouter, B, "POST", "/user-b/connections/conn-1/tools")).status).toBe(404);
    expect(fn.connectionUpsert).not.toHaveBeenCalled();
  });

  it("lets one person's listing add to the shared tool catalog, never prune it", async () => {
    expect((await call(connectionsRouter, A, "POST", "/user-a/connections/conn-1/tools")).status).toBe(200);
    expect(fn.recordServerTools).toHaveBeenLastCalledWith("acme-crm", expect.anything(), { prune: false });
    // An org admin prunes their own org's custom connector, not a shared built-in.
    expect((await call(connectionsRouter, ADMIN, "POST", "/admin-1/connections/conn-2/tools")).status).toBe(200);
    expect(fn.recordServerTools).toHaveBeenLastCalledWith("acme-crm", expect.anything(), { prune: true });
    expect((await call(connectionsRouter, ADMIN, "POST", "/admin-1/connections/conn-3/tools")).status).toBe(200);
    expect(fn.recordServerTools).toHaveBeenLastCalledWith("github", expect.anything(), { prune: false });
  });
});

describe("admin provider-credential adopt", () => {
  it("checks the agent is the admin's org before reading its credential", async () => {
    const got = await call(adminRouter, ADMIN, "POST", "/provider-credentials/cred-1/adopt", { body: { agentId: "agent-9" } });
    expect(got.status).toBe(404);
    expect((await call(adminRouter, B, "POST", "/provider-credentials/cred-1/adopt", { body: { agentId: "agent-1" } })).status).toBe(404);
    expect(fn.agentCredFindUnique).not.toHaveBeenCalled();
  });
});

describe("an org admin revoking a connector's credentials", () => {
  beforeEach(() => {
    state.pins = [
      { agentId: "agent-1", slug: "eu", mcpServerId: "srv-github", orgId: "org-1" },
      { agentId: "agent-2", slug: "eu", mcpServerId: "srv-github", orgId: "org-2" },
    ];
  });

  it("closes a built-in's sessions of their own org's people and agents", async () => {
    expect((await call(adminRouter, ADMIN, "POST", "/mcp-servers/github/revoke-credentials")).status).toBe(200);
    expect(fn.evictSessions.mock.calls).toEqual([[["user-a", "user-b", "agent:agent-1:eu"], "github"]]);
    expect(fn.broadcastMcpRestart).not.toHaveBeenCalled();
  });

  it("restarts their org's own custom connector", async () => {
    expect((await call(adminRouter, ADMIN, "POST", "/mcp-servers/acme-crm/revoke-credentials")).status).toBe(200);
    expect(fn.broadcastMcpRestart).toHaveBeenCalledWith("acme-crm");
    expect(fn.evictSessions).not.toHaveBeenCalled();
  });
});

describe("tools", () => {
  it("leaves another org's custom connector tools out of the catalog", async () => {
    const theirs = await call(toolsRouter, C, "GET", "/");
    expect((theirs.body["data"] as Row[]).map((t) => t["source"])).toEqual(["mcp:github"]);
    const ours = await call(toolsRouter, B, "GET", "/");
    expect((ours.body["data"] as Row[]).map((t) => t["source"])).toEqual(["mcp:github", "mcp:acme-crm"]);
    expect((await call(toolsRouter, NO_ORG, "GET", "/")).status).toBe(404);
  });
});
