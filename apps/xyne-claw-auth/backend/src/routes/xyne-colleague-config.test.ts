import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  findRole: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: {
    xyneColleagueConfig: { findUnique: mocks.findUnique, upsert: mocks.upsert },
    userRole: { findUnique: mocks.findRole },
  },
}));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: mocks.audit }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { adminXyneColleagueRouter, internalXyneColleagueRouter } = await import("./xyne-colleague-config.js");
const { errorMiddleware } = await import("../lib/http.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  // The admin mount is disabled in http/routes.ts (one config for every org: not org-scoped); this
  // stand-in admin gate keeps the router's own behaviour under test until it comes back.
  const adminOnly: express.RequestHandler = (req, res, next) => {
    if (req.headers["x-user-id"] === "admin-1") next();
    else res.status(403).json({ success: false, error: "admin required" });
  };
  app.use("/admin/xyne-colleague", adminOnly, adminXyneColleagueRouter);
  // Stand-in for requireSpacesService: the Spaces service's principal.
  const { enterAs } = await import("../acl/principal.js");
  const asSpaces: express.RequestHandler = (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-spaces" }, next);
  app.use("/internal/xyne-colleague", asSpaces, internalXyneColleagueRouter);
  app.use(errorMiddleware);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const call = async (path: string, init: { method?: string; body?: unknown; user?: string } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-user-id": init.user ?? "admin-1" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as { success: boolean } };
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "default",
  voicePrompt: "old voice",
  routerPrompt: null,
  updatedByUserId: "admin-0",
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  ...over,
});

describe("Xyne Colleague config routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findRole.mockImplementation(async ({ where }) => (where.userId_role.userId === "admin-1" ? { id: "r" } : null));
    mocks.findUnique.mockResolvedValue(null);
  });

  it("admin GET with no row returns all nulls; non-admins get 403", async () => {
    expect(await call("/admin/xyne-colleague")).toEqual({
      status: 200,
      body: { success: true, data: { voicePrompt: null, routerPrompt: null, updatedAt: null, updatedByUserId: null } },
    });
    expect((await call("/admin/xyne-colleague", { user: "member-1" })).status).toBe(403);
    const put = await call("/admin/xyne-colleague", { method: "PUT", user: "member-1", body: { voicePrompt: "x", routerPrompt: null } });
    expect(put.status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("PUT trims, maps blank to null, upserts row default and audits before/after", async () => {
    mocks.findUnique.mockResolvedValue(row());
    const saved = row({ voicePrompt: "new voice", routerPrompt: null, updatedByUserId: "admin-1", updatedAt: new Date("2026-12-17T00:00:00.000Z") });
    mocks.upsert.mockResolvedValue(saved);

    const res = await call("/admin/xyne-colleague", { method: "PUT", body: { voicePrompt: "  new voice \n", routerPrompt: "   " } });

    expect(res).toEqual({
      status: 200,
      body: {
        success: true,
        data: { voicePrompt: "new voice", routerPrompt: null, updatedAt: "2026-12-17T00:00:00.000Z", updatedByUserId: "admin-1" },
      },
    });
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { id: "default" },
      create: { id: "default", voicePrompt: "new voice", routerPrompt: null, updatedByUserId: "admin-1" },
      update: { voicePrompt: "new voice", routerPrompt: null, updatedByUserId: "admin-1" },
    });
    expect(mocks.audit).toHaveBeenCalledWith({
      actorUserId: "admin-1",
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: "xyne-colleague-config",
      description: "Xyne Colleague prompts updated",
      metadata: {
        kind: "xyneColleagueConfig",
        before: { voicePrompt: "old voice", routerPrompt: null },
        after: { voicePrompt: "new voice", routerPrompt: null },
      },
    });
  });

  it.each([
    ["an over-long prompt", { voicePrompt: "x".repeat(40_001), routerPrompt: null }],
    ["a non-string prompt", { voicePrompt: 42, routerPrompt: null }],
    ["a missing key", { voicePrompt: "hi" }],
    ["a non-object body", ["hi"]],
  ])("PUT rejects %s with 400", async (_label, body) => {
    const res = await call("/admin/xyne-colleague", { method: "PUT", body });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("PUT accepts exactly 40000 chars after trim", async () => {
    mocks.upsert.mockResolvedValue(row({ voicePrompt: "x".repeat(40_000) }));
    const res = await call("/admin/xyne-colleague", { method: "PUT", body: { voicePrompt: ` ${"x".repeat(40_000)} `, routerPrompt: null } });
    expect(res.status).toBe(200);
  });

  it("internal GET returns only the two prompts", async () => {
    mocks.findUnique.mockResolvedValue(row({ routerPrompt: "route" }));
    expect(await call("/internal/xyne-colleague/config")).toEqual({
      status: 200,
      body: { success: true, data: { voicePrompt: "old voice", routerPrompt: "route" } },
    });
  });
});
