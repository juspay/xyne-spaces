import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

const mocks = vi.hoisted(() => ({
  userFindMany: vi.fn(),
  userFindFirst: vi.fn(),
  userCount: vi.fn(),
  organizationFindMany: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  backfill: vi.fn(),
  audit: vi.fn(),
  passkey: vi.fn(),
}));

vi.mock("../lib/audit.js", () => ({ writeAuditLog: mocks.audit }));

vi.mock("../db.js", () => ({
  prisma: {
    user: { findMany: mocks.userFindMany, findFirst: mocks.userFindFirst, count: mocks.userCount },
    organization: { findMany: mocks.organizationFindMany },
  },
}));

vi.mock("../middleware/agent-acl.js", () => ({
  requireOrgAdmin: (req: Request, res: Response, next: NextFunction) => {
    if (req.headers["x-test-role"] !== "org-admin") {
      res.status(403).json({ success: false, error: "Organization admin required" });
      return;
    }
    next();
  },
  getRequesterId: (req: Request) => req.headers["x-user-id"] as string | undefined,
  getOrgId: (req: Request) => req.headers["x-org-id"] as string | undefined,
}));

vi.mock("../services/adminDigitalTwinControl.js", () => ({
  AdminDigitalTwinControlError: class AdminDigitalTwinControlError extends Error {},
  adminEnableDigitalTwin: mocks.enable,
  adminDisableDigitalTwin: mocks.disable,
  adminStartDigitalTwinBackfill: mocks.backfill,
  parseAdminBackfillWindow: () => ({}),
  summarizeAdminBackfill: () => ({ status: "not_started" }),
}));

// Every change here asks for it: admin-passkey.routes.test.ts.
vi.mock("../lib/admin-passkey.js", async (importOriginal) => ({ ...(await importOriginal<object>()), requireAdminPasskey: mocks.passkey }));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { HttpError } from "../lib/http.js";
import { adminDigitalTwinRouter } from "./admin-digital-twin.js";

describe("admin Digital Twin router security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.passkey.mockResolvedValue(undefined);
    mocks.userFindMany.mockResolvedValue([]);
    // Users "user-1" and "user-2" are in org-1; anyone else is in another org.
    mocks.userFindFirst.mockImplementation(async ({ where }: { where: { id: string; orgId: string } }) =>
      where.orgId === "org-1" && ["user-1", "user-2"].includes(where.id) ? { id: where.id } : null);
    mocks.userCount.mockResolvedValue(0);
    mocks.organizationFindMany.mockResolvedValue([]);
    // The service saves the change, then queues its jobs.
    const saved = (result: object) => async ({ onSaved }: { onSaved?: () => Promise<void> }) => (await onSaved?.(), result);
    mocks.enable.mockImplementation(saved({ enabledAt: new Date("2026-08-15T00:00:00.000Z"), backfillJobIds: [] }));
    mocks.backfill.mockImplementation(saved({ backfillJobIds: [] }));
    mocks.disable.mockResolvedValue({ cancelledJobs: 0 });
  });

  type RouterLayer = {
    route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> };
    handle: (req: Request, res: Response, next: NextFunction) => unknown;
  };

  const layers = (adminDigitalTwinRouter as unknown as { stack: RouterLayer[] }).stack;

  function responseProbe(): { response: Response; status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> } {
    const status = vi.fn();
    const json = vi.fn();
    const response = { status, json } as unknown as Response;
    status.mockReturnValue(response);
    json.mockReturnValue(response);
    return { response, status, json };
  }

  it("places the org admin guard before every list and mutation route", () => {
    expect(layers[0]?.route).toBeUndefined();
    expect(layers.slice(1).every((layer) => Boolean(layer.route))).toBe(true);

    const { response, status } = responseProbe();
    const next = vi.fn();
    layers[0]!.handle(
      { headers: {} } as Request,
      response,
      next,
    );

    expect(status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    expect(mocks.userFindMany).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });

  it("the disable endpoint ignores unrelated user fields and passes only the path user id", async () => {
    const layer = layers.find((candidate) => candidate.route?.path === "/users/:userId/disable");
    const handler = layer?.route?.stack.at(-1)?.handle;
    expect(handler).toBeTypeOf("function");
    const { response, status, json } = responseProbe();
    await handler!(
      {
        params: { userId: "user-1" },
        headers: { "x-test-role": "org-admin", "x-user-id": "admin-1", "x-org-id": "org-1" },
        body: { name: "Changed name", email: "changed@example.com", role: "CLAW_ADMIN" },
      } as unknown as Request,
      response,
      vi.fn(),
    );

    expect(status).not.toHaveBeenCalled();
    expect(json).toHaveBeenCalledWith({ success: true, data: { disabled: true, cancelledJobs: 0 } });
    expect(mocks.disable).toHaveBeenCalledOnce();
    expect(mocks.disable).toHaveBeenCalledWith("user-1");
    expect(mocks.enable).not.toHaveBeenCalled();
    expect(mocks.backfill).not.toHaveBeenCalled();
  });

  it("the enable endpoint accepts only the backfill window from its request body", async () => {
    const layer = layers.find((candidate) => candidate.route?.path === "/users/:userId/enable");
    const handler = layer?.route?.stack.at(-1)?.handle;
    const { response, status } = responseProbe();
    await handler!(
      {
        params: { userId: "user-2" },
        headers: { "x-test-role": "org-admin", "x-user-id": "admin-1", "x-org-id": "org-1" },
        body: {
          backfill: null,
          name: "Changed name",
          email: "changed@example.com",
          digitalTwinMemoryApprovalMode: "auto",
        },
      } as unknown as Request,
      response,
      vi.fn(),
    );

    expect(status).not.toHaveBeenCalled();
    expect(mocks.enable).toHaveBeenCalledOnce();
    expect(mocks.enable).toHaveBeenCalledWith({ userId: "user-2", backfill: null, onSaved: expect.any(Function) });
  });

  it("answers 409 to a backfill while memory curation is paused, and still enables without one", () => {
    const paused = (path: string) => layers.find((l) => l.route?.path === path)!.route!.stack.at(-2)!.handle;
    for (const path of ["/users/:userId/enable", "/users/:userId/backfill"]) {
      const { response, status } = responseProbe();
      const next = vi.fn();
      paused(path)({ body: { backfill: { from: "2026-05-15", to: "2026-08-15" } } } as Request, response, next);
      expect(status).toHaveBeenCalledWith(409);
      expect(next).not.toHaveBeenCalled();
    }
    const next = vi.fn();
    paused("/users/:userId/enable")({ body: { backfill: null } } as Request, responseProbe().response, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it("returns a paginated, read-only projection instead of full user records", async () => {
    mocks.userFindMany.mockResolvedValue([{
      id: "user-1",
      name: "Ada",
      email: "ada@example.com",
      orgId: "org-1",
      digitalTwinEnabled: true,
      digitalTwinEnabledAt: new Date("2026-08-15T00:00:00.000Z"),
      digitalTwinBackfillState: { secretRawState: "must not leak" },
      org: { name: "Engineering" },
    }]);
    mocks.userCount
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    mocks.organizationFindMany.mockResolvedValue([{ id: "org-1", name: "Engineering" }]);

    const layer = layers.find((candidate) => candidate.route?.path === "/users");
    const handler = layer?.route?.stack.at(-1)?.handle;
    const { response, json } = responseProbe();
    await handler!(
      {
        query: { limit: "25", offset: "25", status: "enabled", search: "Ada", sort: "name_asc", orgId: "org-2" },
        headers: { "x-test-role": "org-admin", "x-org-id": "org-1" },
      } as unknown as Request,
      response,
      vi.fn(),
    );

    expect(mocks.userFindMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 25, take: 25 }));
    // The admin's own org, never the one the query names.
    expect(mocks.userFindMany.mock.calls[0]?.[0]).toMatchObject({ where: { orgId: "org-1" } });
    expect(mocks.organizationFindMany.mock.calls[0]?.[0]).toMatchObject({ where: { id: "org-1" } });
    const payload = json.mock.calls[0]?.[0] as { data: { rows: Array<Record<string, unknown>>; total: number } };
    expect(payload.data.total).toBe(1);
    expect(payload.data.rows[0]).toEqual({
      id: "user-1",
      name: "Ada",
      email: "ada@example.com",
      orgId: "org-1",
      orgName: "Engineering",
      enabled: true,
      enabledAt: new Date("2026-08-15T00:00:00.000Z"),
      backfill: { status: "not_started" },
    });
    expect(payload.data.rows[0]).not.toHaveProperty("digitalTwinBackfillState");
  });

  it("refuses a user in another org (admins are per org)", async () => {
    const layer = layers.find((candidate) => candidate.route?.path === "/users/:userId/disable");
    const handler = layer?.route?.stack.at(-1)?.handle;
    const { response, status } = responseProbe();
    await handler!(
      {
        params: { userId: "user-elsewhere" },
        headers: { "x-test-role": "org-admin", "x-user-id": "admin-1", "x-org-id": "org-1" },
        body: {},
      } as unknown as Request,
      response,
      vi.fn(),
    );

    expect(mocks.disable).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalled();
  });

  const window = { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" };
  async function change(action: string, userId: string, body: unknown = {}): Promise<void> {
    const handler = layers.find((candidate) => candidate.route?.path === `/users/:userId/${action}`)?.route?.stack.at(-1)?.handle;
    await handler!(
      { params: { userId }, headers: { "x-user-id": "admin-1", "x-org-id": "org-1" }, body } as unknown as Request,
      responseProbe().response,
      vi.fn(),
    );
  }

  it.each([
    ["enable", { backfill: window }, window],
    ["disable", {}, {}],
    ["backfill", { backfill: window }, window],
  ])("records %s with the admin and the person", async (action, body, dates) => {
    await change(action, "user-1", body);
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: "admin-1",
      eventType: "AGENT_CONFIG_UPDATED",
      targetId: "user-1",
      metadata: { kind: "digitalTwin", action, ...dates },
    }));
  });

  it("records nothing when the change is refused", async () => {
    await change("disable", "user-elsewhere");
    mocks.enable.mockRejectedValueOnce(new Error("no"));
    await change("enable", "user-1");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  async function changeList(body: { change: string; userIds: string[]; backfill?: unknown }): Promise<unknown> {
    mocks.userFindMany.mockResolvedValue(body.userIds.map((id) => ({ id, name: id, digitalTwinEnabled: body.change !== "enable" })));
    const handler = layers.find((candidate) => candidate.route?.path === "/users/list")?.route?.stack.at(-1)?.handle;
    const { response, json } = responseProbe();
    await handler!({ params: {}, headers: { "x-user-id": "admin-1", "x-org-id": "org-1" }, body } as unknown as Request, response, vi.fn());
    return json.mock.calls[0]?.[0];
  }

  it("records nothing when the passkey is refused, and answers with what to approve", async () => {
    const ask = { action: "digital-twin-disable-list", target: "2 people", role: "org-admin", names: { "user-1": "One" } };
    mocks.passkey.mockRejectedValue(new HttpError(403, "admin-passkey-required", undefined, ask));
    await change("enable", "user-1");
    await change("disable", "user-1");
    await change("backfill", "user-1", { backfill: window });
    expect(await changeList({ change: "disable", userIds: ["user-1", "user-2"] })).toEqual({ success: false, error: "admin-passkey-required", ...ask });
    expect(mocks.passkey).toHaveBeenCalledTimes(4);
    for (const fn of [mocks.enable, mocks.disable, mocks.backfill, mocks.audit]) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    ["enable", undefined, {}],
    ["disable", undefined, {}],
    ["backfill", window, window],
  ])("records %s of a list once per person, only for those it worked for", async (action, backfill, dates) => {
    const service = { enable: mocks.enable, disable: mocks.disable, backfill: mocks.backfill }[action]!;
    service.mockRejectedValueOnce(new Error("no"));
    await changeList({ change: action, userIds: ["user-1", "user-2", "user-3"], backfill });
    expect(mocks.audit.mock.calls.map(([row]) => [row.actorUserId, row.targetId, row.metadata])).toEqual(
      ["user-2", "user-3"].map((id) => ["admin-1", id, { kind: "digitalTwin", action, ...dates }]),
    );
  });
});
