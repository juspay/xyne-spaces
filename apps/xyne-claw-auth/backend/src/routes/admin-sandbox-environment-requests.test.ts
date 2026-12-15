import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ approve: [] as unknown[][], reject: [] as unknown[][], submit: [] as unknown[][], verify: [] as unknown[][] }));
const view = { id: "req-1", name: "acme-web", workspaceId: "ws_1", requestedBy: { id: "asker" }, filesFingerprint: "f".repeat(64), files: [] };

vi.mock("../lib/sandbox-environment/requests.js", () => ({
  requestStore: {},
  approveRequest: vi.fn(async (...args: unknown[]) => (calls.approve.push(args), view)),
  rejectRequest: vi.fn(async (...args: unknown[]) => (calls.reject.push(args), view)),
  submitRequest: vi.fn(async (...args: unknown[]) => (calls.submit.push(args), view)),
  listRequests: vi.fn(async () => [view]),
  verifyFiles: vi.fn(async (...args: unknown[]) => (calls.verify.push(args), { ok: true, fingerprint: "f", files: [] })),
  requestDetail: vi.fn(async () => ({ ...view, preview: null })),
  approvedFiles: vi.fn(async () => ({
    row: { key: "acme-web", filesFingerprint: "f".repeat(64), reviewedAt: new Date("2026-12-14T00:00:00Z"), updatedAt: new Date("2026-12-14T00:00:00Z") },
    files: [{ path: "acme-web/01-acme-web-golden-pvc.yaml", content: "kind: PersistentVolumeClaim\n", sha256: "0".repeat(64) }],
  })),
}));
vi.mock("../lib/sandbox-environment/platform.js", () => ({ loadSandboxEnvironmentPlatform: vi.fn(async () => "PLATFORM") }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) }));

const { adminSandboxEnvironmentRequestsRouter } = await import("./admin-sandbox-environment-requests.js");
const { errorMiddleware } = await import("../lib/http.js");

describe("sandbox environment request routes", () => {
  let base = "";
  let close: () => void;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/requests", adminSandboxEnvironmentRequestsRouter);
    app.use(errorMiddleware);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/requests`;
    close = () => server.close();
  });
  afterAll(() => close());
  beforeEach(() => {
    calls.approve.length = 0;
    calls.reject.length = 0;
    calls.submit.length = 0;
  });

  const post = (path: string, body: unknown, userId: string | null = "admin") =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(userId ? { "x-user-id": userId } : {}) },
      body: JSON.stringify(body),
    });

  it("approves by id: nothing the caller sends in the body reaches the approval", async () => {
    const res = await post("/req-1/approve", { fields: { name: "evil" }, workspaceId: "other", files: ["x"], config: { template: "any" } });
    expect(res.status).toBe(200);
    expect(calls.approve).toEqual([[{}, "PLATFORM", "admin", "req-1"]]);
  });

  it("rejects by id with only the note", async () => {
    await post("/req-1/reject", { note: "use the shared one", fields: { name: "evil" } });
    expect(calls.reject).toEqual([[{}, "admin", "req-1", "use the shared one"]]);
  });

  it("submits the fields under the caller's own id", async () => {
    await post("/", { fields: { name: "acme-web" }, requestedByUserId: "someone-else" }, "asker");
    expect(calls.submit).toEqual([[{}, "PLATFORM", "asker", { name: "acme-web" }]]);
  });

  it("checks files by the request's id and the list that was sent", async () => {
    const files = [{ path: "01-acme-web-golden-pvc.yaml", sha256: "0".repeat(64) }];
    const res = await post("/req-1/verify", { files, fingerprint: "ignored" });
    expect(await res.json()).toMatchObject({ data: { ok: true } });
    expect(calls.verify).toEqual([[{}, "req-1", files]]);
  });

  it("refuses a call with no signed-in user", async () => {
    expect((await post("/req-1/approve", {}, null)).status).toBe(401);
    expect((await post("/", { fields: {} }, null)).status).toBe(401);
    expect(calls.approve).toEqual([]);
    expect(calls.submit).toEqual([]);
  });

  it("gives the files as one tar download, never cached", async () => {
    const res = await fetch(`${base}/req-1/files.tar`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-tar");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="acme-web-sandbox-environment.tar"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 100).toString("utf8").replace(/\0.*$/, "")).toBe("01-acme-web-golden-pvc.yaml");
  });
});
