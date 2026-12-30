/**
 * Spaces stamps a new app user AGENT or APP from this answer, once and for good,
 * so the cases that matter are the ones the `/agents` list gets wrong (personal,
 * disabled) and an error never reading as "not an agent".
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

const findBySpacesAppId = vi.hoisted(() => vi.fn());

vi.mock("../repositories/index.js", () => ({
  agentRepository: { findBySpacesAppId },
}));

// GET /installed reads through the real ACL backstop.
const db = vi.hoisted(() => ({ current: undefined as unknown as { client: Record<string, unknown> } }));
vi.mock("../db.js", () => ({ prisma: new Proxy({}, { get: (_t, name) => db.current.client[name as string] }) }));
const { memoryDb } = await import("../acl/memory-db.testkit.js");
// Spaces signs the query that carries a workspace's facts (lib/service-assertion.ts qh).
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ set: async () => "OK" }) } }));
const { CONFIG } = await import("../config.js");
const { queryHash } = await import("../lib/service-assertion.js");
const spacesKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
Object.assign(CONFIG, { spacesDelegationPublicKeys: { "spaces-1": spacesKey.publicKey.export({ type: "spki", format: "pem" }).toString() } });
function spacesAssertion(path: string, claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "ES256", typ: "xyne-service+jwt", kid: "spaces-1" })}.${b64({ iss: "xyne-spaces", aud: "xyne-claw-auth", iat: now, exp: now + 60, jti: randomUUID(), htm: "GET", htu: path, ...claims })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key: spacesKey.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

const { agentsInternalRouter } = await import("./agents-internal.js");

function handlerFor(method: string, path: string): (req: Request, res: Response) => Promise<void> {
  type Layer = {
    route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  };
  const stack = (agentsInternalRouter as unknown as { stack: Layer[] }).stack;
  const layer = stack.find((l) => l.route?.path === path && l.route?.methods[method]);
  if (!layer?.route) throw new Error(`no handler for ${method.toUpperCase()} ${path}`);
  // The handler, after the route's guard (its own test below).
  return layer.route.stack.at(-1)!.handle as (req: Request, res: Response) => Promise<void>;
}

function mockRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

const lookup = handlerFor("get", "/by-spaces-app/:spacesAppId");

async function call(spacesAppId: string) {
  const res = mockRes();
  await lookup({ params: { spacesAppId } } as unknown as Request, res);
  return res;
}

describe("GET /internal/agents/by-spaces-app/:spacesAppId: who may ask", () => {
  it("is Spaces' service only", async () => {
    const { runAs } = await import("../acl/principal.js");
    type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: () => void) => unknown }> } };
    const guardHandle = (agentsInternalRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/by-spaces-app/:spacesAppId")!.route!.stack[0]!.handle;
    for (const p of [{ kind: "service", name: "xyne-claw" }, { kind: "user", userId: "u", ids: ["u"], orgId: "o" }] as const) {
      const res = mockRes();
      const next = vi.fn();
      await runAs(p, () => guardHandle({ params: { spacesAppId: "app" }, query: {}, body: {} } as unknown as Request, res, next));
      expect(res.statusCode).toBe(403);
      expect(next).not.toHaveBeenCalled();
    }
  });
});

describe("GET /internal/agents/by-spaces-app/:spacesAppId", () => {
  beforeEach(() => findBySpacesAppId.mockReset());

  it("is an agent when an agent is published as this app", async () => {
    findBySpacesAppId.mockResolvedValueOnce({ id: "a1", scope: "global", enabled: true });
    const res = await call("app-1");
    expect(findBySpacesAppId).toHaveBeenCalledWith("app-1");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: { isAgent: true } });
  });

  it("counts personal (cloned) and disabled agents — no visibility or enabled filter", async () => {
    findBySpacesAppId.mockResolvedValueOnce({ id: "a2", scope: "personal", enabled: false });
    const res = await call("app-2");
    expect(res.body).toEqual({ success: true, data: { isAgent: true } });
  });

  it("is not an agent when no agent points at the app", async () => {
    findBySpacesAppId.mockResolvedValueOnce(null);
    const res = await call("plain-app");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: { isAgent: false } });
  });

  it("fails with 500 rather than answering 'not an agent' when the lookup throws", async () => {
    findBySpacesAppId.mockRejectedValueOnce(new Error("db down"));
    const res = await call("app-3");
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: "Agent lookup failed" });
  });

  it("rejects a blank id without querying", async () => {
    const res = await call("  ");
    expect(res.statusCode).toBe(400);
    expect(findBySpacesAppId).not.toHaveBeenCalled();
  });
});

describe("GET /internal/agents/installed", () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: (err?: unknown) => void) => unknown }> } };
  const chain = (agentsInternalRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/installed")!.route!.stack.map((s) => s.handle);
  const spaces = { kind: "service", name: "xyne-spaces" } as const;

  const agent = (id: string, orgId: string, extra: Record<string, unknown> = {}) => ({
    id, orgId, slug: id, name: id.toUpperCase(), description: `${id} agent`, color: "#000", scope: "global",
    enabled: true, isDefault: false, config: {}, spacesAppId: `first-app-${id}`, spacesAppUserId: `first-bot-${id}`, ...extra,
  });

  beforeEach(() => {
    db.current = memoryDb({
      ConnectedSurface: [
        { id: "cs-a", surfaceId: "spaces", surfaceTenantId: "ws-a", orgId: "org-a", status: "ACTIVE" },
        { id: "cs-b", surfaceId: "spaces", surfaceTenantId: "ws-b", orgId: "org-b", status: "ACTIVE" },
        { id: "cs-x1", surfaceId: "spaces", surfaceTenantId: "ws-split", orgId: "org-a", status: "ACTIVE" },
        { id: "cs-x2", surfaceId: "spaces", surfaceTenantId: "ws-split", orgId: "org-b", status: "ACTIVE" },
        { id: "cs-off", surfaceId: "spaces", surfaceTenantId: "ws-off", orgId: "org-a", status: "INACTIVE" },
      ],
      SurfaceTenantLink: [{ id: "stl-c", surfaceType: "spaces", surfaceTenantId: "ws-c", orgId: "org-c" }],
      // Members' Spaces identities don't map a workspace: ws-d has only these.
      UserSurfaceIdentity: [
        { id: "usi-1", surfaceId: "spaces", surfaceWorkspaceId: "ws-d", surfaceUserId: "s-1", orgId: "org-c", status: "ACTIVE" },
      ],
      Agent: [
        agent("alpha", "org-a"),
        agent("personal", "org-a", { scope: "personal", slug: "my-helper" }),
        agent("paused", "org-a", { enabled: false }),
        agent("not-added", "org-a"),
        agent("beta", "org-b"),
        agent("gamma", "org-c"),
      ],
      AgentSpacesInstall: [
        { agentId: "alpha", workspaceId: "ws-a", appId: "app-alpha-a", botUserId: "bot-alpha-a" },
        { agentId: "personal", workspaceId: "ws-a", appId: "app-personal-a", botUserId: "bot-personal-a" },
        { agentId: "paused", workspaceId: "ws-a", appId: "app-paused-a", botUserId: "bot-paused-a" },
        // another org's agent with a row in ws-a: not this workspace's org's
        { agentId: "beta", workspaceId: "ws-a", appId: "app-beta-a", botUserId: "bot-beta-a" },
        { agentId: "beta", workspaceId: "ws-b", appId: "app-beta-b", botUserId: "bot-beta-b" },
        { agentId: "gamma", workspaceId: "ws-c", appId: "app-gamma-c", botUserId: "bot-gamma-c" },
        { agentId: "gamma", workspaceId: "ws-d", appId: "app-gamma-d", botUserId: "bot-gamma-d" },
      ],
    });
  });

  /** GET /installed as `p`; Spaces' query is signed unless `signed` is false. */
  async function get(p: Parameters<typeof import("../acl/principal.js").runAs>[0], query: Record<string, unknown>, signed = true) {
    const { runAs } = await import("../acl/principal.js");
    const { authenticateCaller } = await import("../lib/service-assertion.js");
    const res = mockRes();
    const path = "/claw/api/v1/internal/agents/installed";
    const qs = new URLSearchParams(query as Record<string, string>).toString();
    const assertion = spacesAssertion(path, signed ? { qh: queryHash(qs) } : {});
    const req = { method: "GET", originalUrl: `${path}?${qs}`, params: {}, query, body: {}, headers: { "x-service-assertion": assertion } } as unknown as Request;
    expect(await authenticateCaller(req, ["xyne-spaces"])).toBe("xyne-spaces");
    await runAs(p, async () => {
      for (const handle of chain) {
        let passed = false;
        await handle(req, res, (err) => { if (err) throw err; passed = true; });
        if (!passed) return;
      }
    });
    return res;
  }

  it("lists only the workspace's org's enabled global agents added there, with this workspace's app and bot", async () => {
    const res = await get(spaces, { workspaceId: "ws-a" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: [{
        id: "alpha", slug: "alpha", name: "ALPHA", description: "alpha agent", color: "#000", enabled: true, isDefault: false,
        proactivity: expect.any(Object), spacesAppId: "app-alpha-a", spacesAppUserId: "bot-alpha-a",
      }],
    });
  });

  it("with a slug, answers for that one agent added there, whatever its scope or enabled", async () => {
    const slugs = async (workspaceId: string, slug: string) =>
      ((await get(spaces, { workspaceId, slug })).body as { data: Array<{ slug: string }> }).data.map((a) => a.slug);
    const { data } = (await get(spaces, { workspaceId: "ws-a", slug: "my-helper" })).body as { data: unknown[] };
    expect(data).toEqual([expect.objectContaining({ id: "personal", slug: "my-helper", spacesAppId: "app-personal-a", spacesAppUserId: "bot-personal-a" })]);
    expect(await slugs("ws-a", "paused")).toEqual(["paused"]);
    expect(await slugs("ws-a", "not-added")).toEqual([]);
    expect(await slugs("ws-a", "beta")).toEqual([]);
  });

  it("keeps each org to its own workspace", async () => {
    const b = await get(spaces, { workspaceId: "ws-b" });
    expect((b.body as { data: Array<{ slug: string; spacesAppId: string }> }).data).toEqual([expect.objectContaining({ slug: "beta", spacesAppId: "app-beta-b" })]);
    // the older surface_tenant_links mapping still names the org
    const c = await get(spaces, { workspaceId: "ws-c" });
    expect((c.body as { data: Array<{ slug: string }> }).data.map((a) => a.slug)).toEqual(["gamma"]);
  });

  it("is 404 workspace_unmapped for a workspace mapped to no org, to two, or only by an inactive mapping or its members", async () => {
    for (const workspaceId of ["ws-unknown", "ws-split", "ws-off", "ws-d"]) {
      const res = await get(spaces, { workspaceId });
      expect(res.statusCode).toBe(404);
      // Spaces reads only this body as "no agents"; a route's own 404 stays an error there.
      expect(res.body).toEqual({ success: false, error: "workspace_unmapped" });
    }
  });

  it("an INACTIVE mapping is not overridden by an older surface_tenant_links row", async () => {
    const tables = (db.current as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables;
    tables["ConnectedSurface"]!.push({ id: "cs-c-off", surfaceId: "spaces", surfaceTenantId: "ws-c", orgId: "org-c", status: "INACTIVE" });
    const res = await get(spaces, { workspaceId: "ws-c" });
    expect(res.body).toEqual({ success: false, error: "workspace_unmapped" });
  });

  describe("with what Spaces says about the workspace (spacesOrgId, workspaceStatus)", () => {
    const tables = () => (db.current as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables;
    const workspaceRows = (ws: string) => tables()["ConnectedSurface"]!.filter((r) => r["surfaceTenantId"] === ws);
    beforeEach(() => {
      // The Spaces orgs Claw has an org for (spaces-sync's org links).
      tables()["ConnectedSurface"]!.push(
        { id: "cs-org-a", surfaceId: "spaces", surfaceTenantId: "", surfaceOrgId: "sorg-a", orgId: "org-a", status: "ACTIVE" },
        { id: "cs-org-b", surfaceId: "spaces", surfaceTenantId: "", surfaceOrgId: "sorg-b", orgId: "org-b", status: "ACTIVE" },
      );
      tables()["Surface"] = [{ id: "spaces", key: "spaces" }];
      tables()["AgentSpacesInstall"]!.push({ agentId: "alpha", workspaceId: "ws-new", appId: "app-alpha-new", botUserId: "bot-alpha-new" });
    });

    it("registers a workspace Claw hasn't seen in its Spaces org's Claw org, then lists its agents", async () => {
      const res = await get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" });
      expect((res.body as { data: Array<{ slug: string }> }).data.map((a) => a.slug)).toEqual(["alpha"]);
      expect(workspaceRows("ws-new")).toEqual([expect.objectContaining({ orgId: "org-a", surfaceOrgId: "sorg-a", status: "ACTIVE" })]);
      // Registered: a later call without the values finds it.
      expect((await get(spaces, { workspaceId: "ws-new" })).statusCode).toBe(200);
    });

    it("answers a mapping already as Spaces says from one read, and writes only a missing or changed one", async () => {
      let transactions = 0;
      const inner = db.current.client;
      db.current = { ...db.current, client: new Proxy({}, { get: (_t, name) => (name === "$transaction" && transactions++, inner[name as string]) }) };
      await get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" });
      expect(transactions).toBe(1);
      expect((await get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" })).statusCode).toBe(200);
      expect(transactions).toBe(1);
      await get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-a", workspaceStatus: "ARCHIVED" });
      expect(transactions).toBe(2);
      expect(workspaceRows("ws-new")).toEqual([expect.objectContaining({ status: "INACTIVE" })]);
    });

    it("confirms a mapped workspace", async () => {
      const res = await get(spaces, { workspaceId: "ws-a", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" });
      expect((res.body as { data: Array<{ slug: string }> }).data.map((a) => a.slug)).toEqual(["alpha"]);
      expect(workspaceRows("ws-a")).toEqual([expect.objectContaining({ orgId: "org-a", surfaceOrgId: "sorg-a" })]);
    });

    it("refuses (409) a workspace already mapped to another org, and changes nothing", async () => {
      await expect(get(spaces, { workspaceId: "ws-b", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" })).rejects.toMatchObject({ status: 409 });
      expect(workspaceRows("ws-b")).toEqual([expect.objectContaining({ orgId: "org-b", status: "ACTIVE" })]);
    });

    it("a non-ACTIVE workspace becomes INACTIVE and has no agents, then or later", async () => {
      const res = await get(spaces, { workspaceId: "ws-a", spacesOrgId: "sorg-a", workspaceStatus: "ARCHIVED" });
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ success: true, data: [] });
      expect(workspaceRows("ws-a")).toEqual([expect.objectContaining({ status: "INACTIVE" })]);
      expect((await get(spaces, { workspaceId: "ws-a" })).body).toEqual({ success: false, error: "workspace_unmapped" });
    });

    it("refuses facts the service assertion didn't sign, and changes nothing", async () => {
      await expect(get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-a", workspaceStatus: "ACTIVE" }, false)).rejects.toMatchObject({ status: 400 });
      expect(workspaceRows("ws-new")).toEqual([]);
    });

    it("a Spaces org Claw has no org for leaves the workspace unmapped (no org taken from the request)", async () => {
      const res = await get(spaces, { workspaceId: "ws-new", spacesOrgId: "sorg-unknown", workspaceStatus: "ACTIVE", orgId: "org-a" });
      expect(res.body).toEqual({ success: false, error: "workspace_unmapped" });
      expect(workspaceRows("ws-new")).toEqual([]);
    });
  });

  it("on an empty database, the first call naming a workspace creates its Spaces org's Claw org, org link and mapping", async () => {
    db.current = memoryDb({ ConnectedSurface: [], Surface: [], Organization: [], Agent: [], AgentSpacesInstall: [] });
    const tables = (db.current as unknown as { tables: Record<string, Array<Record<string, unknown>>> }).tables;
    const res = await get(spaces, { workspaceId: "ws-fresh", spacesOrgId: "sorg-fresh", workspaceStatus: "ACTIVE", spacesOrgName: "Fresh Co" });
    expect(res.body).toEqual({ success: true, data: [] });
    const [org] = tables["Organization"]!;
    expect(tables["Organization"]).toEqual([expect.objectContaining({ name: "Fresh Co", status: "ACTIVE" })]);
    expect(tables["ConnectedSurface"]).toEqual(expect.arrayContaining([
      expect.objectContaining({ orgId: org!["id"], surfaceId: "spaces", surfaceTenantId: "", surfaceOrgId: "sorg-fresh" }),
      expect.objectContaining({ orgId: org!["id"], surfaceId: "spaces", surfaceTenantId: "ws-fresh", surfaceOrgId: "sorg-fresh", status: "ACTIVE" }),
    ]));
    // A second workspace of the org joins the same Claw org.
    await get(spaces, { workspaceId: "ws-fresh-2", spacesOrgId: "sorg-fresh", workspaceStatus: "ACTIVE", spacesOrgName: "Fresh Co" });
    expect(tables["Organization"]).toHaveLength(1);
    expect(tables["ConnectedSurface"]!.find((r) => r["surfaceTenantId"] === "ws-fresh-2")).toMatchObject({ orgId: org!["id"] });
  });

  it("needs a workspaceId", async () => {
    const res = await get(spaces, {});
    expect(res.statusCode).toBe(400);
  });

  it("refuses every caller but Spaces' service", async () => {
    for (const p of [
      { kind: "service", name: "xyne-claw" },
      { kind: "user", userId: "u", ids: ["u"], orgId: "org-a" },
    ] as const) {
      const res = await get(p, { workspaceId: "ws-a" });
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ success: false, error: "Not allowed" });
    }
  });
});

describe("GET /internal/agents/run-tools", () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: (err?: unknown) => void) => unknown }> } };
  const chain = (agentsInternalRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/run-tools")!.route!.stack.map((s) => s.handle);
  const spaces = { kind: "service", name: "xyne-spaces" } as const;

  beforeEach(() => {
    db.current = memoryDb({
      ConnectedSurface: [{ id: "cs-a", surfaceId: "spaces", surfaceTenantId: "ws-a", orgId: "org-a", status: "ACTIVE" }],
      Agent: [
        {
          id: "support", orgId: "org-a", slug: "support", name: "Support", scope: "global", enabled: true, delegationTier: "standard",
          kbScope: "COLLECTIONS", config: { tools: { subagents: ["spaces"], direct: ["spaces-create-ticket"], custom: ["web-search"], callableAgents: ["helper"] } },
        },
        { id: "boss", orgId: "org-a", slug: "boss", name: "Boss", scope: "global", enabled: true, delegationTier: "orchestrator", kbScope: "USER", config: {} },
        { id: "elsewhere", orgId: "org-a", slug: "elsewhere", name: "Elsewhere", scope: "global", enabled: true, delegationTier: "standard", kbScope: "COLLECTIONS", config: {} },
      ],
      Skill: [{ id: "sk-1", slug: "triage", name: "Triage" }],
      AgentSkill: [{ id: "as-1", agentId: "support", skillId: "sk-1" }],
      AgentCollection: [
        { id: "ac-1", agentId: "support", collectionId: "col-1", fileId: null },
        { id: "ac-2", agentId: "support", collectionId: "col-1", fileId: "f-1" },
      ],
      AgentSpacesInstall: [
        { agentId: "support", workspaceId: "ws-a", appId: "app-s", botUserId: "bot-s" },
        { agentId: "boss", workspaceId: "ws-a", appId: "app-b", botUserId: "bot-b" },
      ],
    });
  });

  async function get(query: Record<string, string>) {
    const { runAs } = await import("../acl/principal.js");
    const { authenticateCaller } = await import("../lib/service-assertion.js");
    const res = mockRes();
    const path = "/claw/api/v1/internal/agents/run-tools";
    const qs = new URLSearchParams(query).toString();
    const req = {
      method: "GET", originalUrl: `${path}?${qs}`, params: {}, query, body: {},
      headers: { "x-service-assertion": spacesAssertion(path, { qh: queryHash(qs) }) },
    } as unknown as Request;
    expect(await authenticateCaller(req, ["xyne-spaces"])).toBe("xyne-spaces");
    await runAs(spaces, async () => {
      for (const handle of chain) {
        let passed = false;
        await handle(req, res, (err) => { if (err) throw err; passed = true; });
        if (!passed) return;
      }
    });
    return res;
  }

  it("answers what a run of an installed agent can be limited to, in the ids a run narrows by", async () => {
    const res = await get({ workspaceId: "ws-a", slug: "support" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        tools: { subagents: ["spaces"], direct: ["spaces-create-ticket"], custom: ["web-search"], callableAgents: ["helper"] },
        skills: [{ slug: "triage", name: "Triage" }],
        kbScope: "COLLECTIONS",
        collections: ["col-1"],
      },
    });
  });

  it("has no tool list for an orchestrator with nothing selected", async () => {
    const res = await get({ workspaceId: "ws-a", slug: "boss" });
    expect((res.body as { data: { tools: unknown; kbScope: string } }).data).toMatchObject({ tools: null, kbScope: "USER" });
  });

  it("refuses an agent not added to the workspace", async () => {
    expect((await get({ workspaceId: "ws-a", slug: "elsewhere" })).statusCode).toBe(404);
    expect((await get({ workspaceId: "ws-a", slug: "nobody" })).statusCode).toBe(404);
  });
});
