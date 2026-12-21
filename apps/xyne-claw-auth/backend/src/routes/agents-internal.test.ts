/**
 * Spaces stamps a new app user AGENT or APP from this answer, once and for good,
 * so the cases that matter are the ones the `/agents` list gets wrong (personal,
 * disabled) and an error never reading as "not an agent".
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const findBySpacesAppId = vi.hoisted(() => vi.fn());

vi.mock("../repositories/index.js", () => ({
  agentRepository: { findBySpacesAppId },
}));

// GET /installed reads through the real ACL backstop.
const db = vi.hoisted(() => ({ current: undefined as unknown as { client: Record<string, unknown> } }));
vi.mock("../db.js", () => ({ prisma: new Proxy({}, { get: (_t, name) => db.current.client[name as string] }) }));
const { memoryDb } = await import("../acl/memory-db.testkit.js");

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
        { id: "cs-a", surfaceId: "spaces", surfaceTenantId: "ws-a", orgId: "org-a" },
        { id: "cs-b", surfaceId: "spaces", surfaceTenantId: "ws-b", orgId: "org-b" },
        { id: "cs-x1", surfaceId: "spaces", surfaceTenantId: "ws-split", orgId: "org-a" },
        { id: "cs-x2", surfaceId: "spaces", surfaceTenantId: "ws-split", orgId: "org-b" },
      ],
      SurfaceTenantLink: [{ id: "stl-c", surfaceType: "spaces", surfaceTenantId: "ws-c", orgId: "org-c" }],
      // Workspaces spaces-sync never mapped: their members' active Spaces identities name the org.
      UserSurfaceIdentity: [
        { id: "usi-1", surfaceId: "spaces", surfaceWorkspaceId: "ws-d", surfaceUserId: "s-1", orgId: "org-c", status: "ACTIVE" },
        { id: "usi-2", surfaceId: "spaces", surfaceWorkspaceId: "ws-d", surfaceUserId: "s-2", orgId: "org-c", status: "ACTIVE" },
        { id: "usi-3", surfaceId: "spaces", surfaceWorkspaceId: "ws-e", surfaceUserId: "s-3", orgId: "org-a", status: "ACTIVE" },
        { id: "usi-4", surfaceId: "spaces", surfaceWorkspaceId: "ws-e", surfaceUserId: "s-4", orgId: "org-b", status: "ACTIVE" },
        { id: "usi-5", surfaceId: "spaces", surfaceWorkspaceId: "ws-f", surfaceUserId: "s-5", orgId: "org-a", status: "INACTIVE" },
      ],
      Agent: [
        agent("alpha", "org-a"),
        agent("personal", "org-a", { scope: "personal" }),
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

  async function get(p: Parameters<typeof import("../acl/principal.js").runAs>[0], query: Record<string, unknown>) {
    const { runAs } = await import("../acl/principal.js");
    const res = mockRes();
    const req = { method: "GET", params: {}, query, body: {} } as unknown as Request;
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

  it("keeps each org to its own workspace", async () => {
    const b = await get(spaces, { workspaceId: "ws-b" });
    expect((b.body as { data: Array<{ slug: string; spacesAppId: string }> }).data).toEqual([expect.objectContaining({ slug: "beta", spacesAppId: "app-beta-b" })]);
    // the older surface_tenant_links mapping still names the org
    const c = await get(spaces, { workspaceId: "ws-c" });
    expect((c.body as { data: Array<{ slug: string }> }).data.map((a) => a.slug)).toEqual(["gamma"]);
  });

  it("names the org of a workspace spaces-sync never mapped by its members' active Spaces identities", async () => {
    const d = await get(spaces, { workspaceId: "ws-d" });
    expect((d.body as { data: Array<{ slug: string; spacesAppId: string }> }).data).toEqual([expect.objectContaining({ slug: "gamma", spacesAppId: "app-gamma-d" })]);
  });

  it("is 404 for a workspace mapped to no org, or to two", async () => {
    // ws-e's members are in two orgs; ws-f's only identity is inactive.
    for (const workspaceId of ["ws-unknown", "ws-split", "ws-e", "ws-f"]) {
      const res = await get(spaces, { workspaceId });
      expect(res.statusCode).toBe(404);
      expect(res.body).toEqual({ success: false, error: "Not found" });
    }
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
