/** The note on a rejected connector: stored by the data plane; the row drops its marker when the connector is sent in again. */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ note: null as string | null, status: "pending", update: vi.fn(), review: vi.fn(), edited: false, storeText: vi.fn(), deleteTexts: vi.fn(async (..._args: unknown[]) => undefined) }));
const row = () => ({ id: "srv-1", name: "Wiki", type: "custom-wiki", custom: { mcpServerId: "srv-1", orgId: "org-1", ownerUserId: "user-1", status: m.status, updatedAt: new Date(1000), reviewNote: m.note } });

vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../middleware/agent-acl.js", async (original) => ({ ...(await original<object>()), getRequesterId: () => "admin-1", getOrgId: () => "org-1", isOrgAdmin: async () => true }));
vi.mock("../db.js", () => ({
  prisma: {
    mcpServer: { findUnique: async () => row(), findFirst: async () => row(), findUniqueOrThrow: async () => row(), update: async (args: { data: unknown }) => (m.update(args.data), row()), delete: async () => row() },
    customConnector: {
      updateMany: async ({ where, data }: { where: { mcpServerId: string; status: string; updatedAt: Date }; data: unknown }) => {
        if (m.edited || where.mcpServerId !== "srv-1" || where.status !== m.status || where.updatedAt.getTime() !== 1000) return { count: 0 };
        m.review(data);
        return { count: 1 };
      },
    },
  },
}));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: async () => undefined }));
vi.mock("../lib/data-plane.js", async (original) => ({ ...(await original<object>()), storeText: m.storeText, deleteTexts: m.deleteTexts, deleteNamedTexts: m.deleteTexts, forgetConnectorAddress: async () => undefined }));

const { serversRouter: router } = await import("./servers.js");
const { errorMiddleware } = await import("../lib/http.js");
const { DataPlaneError } = await import("../lib/data-plane.js");

const call = (method: string, url: string, body: Record<string, unknown> = {}) =>
  new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
    let status = 200;
    const req = { method, url, originalUrl: url, headers: {}, query: {}, body } as unknown as Request;
    const res = { status: (code: number) => ((status = code), res), setHeader: () => res, json: (payload: Record<string, unknown>) => (resolve({ status, body: payload }), res) } as unknown as Response;
    router(req, res, (err?: unknown) => errorMiddleware(err, req, res, () => resolve({ status: 404, body: {} })));
  });

const MARKER = `⟦text:t_${"a".repeat(24)}⟧`;
const note = { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "a.b.c" };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(m, { note: null, status: "pending", edited: false });
});

describe("a connector's review note", () => {
  it("is stored for the connector, and the row holds its marker", async () => {
    m.storeText.mockResolvedValueOnce({ marker: MARKER });
    expect((await call("POST", "/publish-requests/srv-1/reject", { note })).status).toBe(200);
    expect(m.storeText).toHaveBeenCalledWith({ orgId: "org-1", userId: "admin-1" }, "connector-note", { orgId: "org-1", serverId: "srv-1" }, note, { base: undefined });
    expect(m.review.mock.lastCall![0]).toMatchObject({ status: "rejected", reviewNote: MARKER });
  });

  it("may be left out; a readable or too long one rejects nothing", async () => {
    expect((await call("POST", "/publish-requests/srv-1/reject")).status).toBe(200);
    expect(m.review.mock.lastCall![0]).toMatchObject({ reviewNote: null });
    m.review.mockClear();
    expect((await call("POST", "/publish-requests/srv-1/reject", { note: "Not yet" })).status).toBe(400);
    m.storeText.mockRejectedValueOnce(new DataPlaneError(413, "refused", "text-too-long"));
    expect(await call("POST", "/publish-requests/srv-1/reject", { note })).toMatchObject({ status: 400, body: { error: "The note is too long" } });
    expect(m.review).not.toHaveBeenCalled();
  });

  it("rejects nothing when the connector was edited meanwhile", async () => {
    m.edited = true;
    expect(await call("POST", "/publish-requests/srv-1/reject")).toMatchObject({ status: 409, body: { error: "The connector changed since you opened it; review it again" } });
  });

  it("leaves the row when the connector is sent in again or deleted, and no text is deleted", async () => {
    Object.assign(m, { note: MARKER, status: "rejected" });
    expect((await call("POST", "/srv-1/request-publish")).status).toBe(200);
    expect(m.update.mock.lastCall![0]).toMatchObject({ custom: { update: { status: "pending", reviewNote: null } } });
    expect((await call("DELETE", "/srv-1")).status).toBe(200);
    expect(m.deleteTexts).not.toHaveBeenCalled();
  });
});
