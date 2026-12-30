/** What was approved for a custom connector is taken back at the data plane before its row changes; an approval covers its URL and headers. */
import type { Request, Response, Router } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const m = vi.hoisted(() => ({
  steps: [] as string[],
  row: {} as Record<string, unknown> | null,
  pendingCount: 0,
  forget: vi.fn(),
  passkey: vi.fn(),
}));

vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] ||= Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("hex");
});
vi.mock("../db.js", () => ({
  prisma: {
    mcpServer: {
      findUnique: async () => m.row?.["id"] ? m.row : null,
      count: async () => m.pendingCount,
      create: async () => { m.steps.push("create"); return m.row; },
      update: async () => { m.steps.push("update"); return m.row; },
      delete: async () => { m.steps.push("delete"); return m.row; },
      findUniqueOrThrow: async () => m.row,
    },
    tool: { deleteMany: async ({ where }: { where: { source: string } }) => void m.steps.push(`clear ${where.source}`) },
    customConnector: {
      updateMany: async () => { m.steps.push("approve"); return { count: 1 }; },
      findFirst: async () => ({ ownerUserId: "author" }),
    },
  },
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), forgetConnectorAddress: m.forget }));
vi.mock("../lib/admin-passkey.js", async (importOriginal) => ({ ...(await importOriginal<object>()), requireAdminPasskey: m.passkey }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isOrgAdmin: vi.fn(async (userId: string) => userId === "admin"),
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
}));

const { runAs } = await import("../acl/principal.js");
const { DataPlaneError } = await import("../lib/data-plane.js");
const { serversRouter } = await import("./servers.js");
const { connectorApprovalTarget } = await import("xyne-claw-shared/mcp/connector-address");

function call(userId: string, method: string, url: string, body: Row = {}): Promise<number> {
  return runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => new Promise<number>((resolve) => {
    let status = 200;
    const req = { method, url, originalUrl: url, headers: { "x-user-id": userId, "x-org-id": "org-1" }, body, query: {} } as unknown as Request;
    const res = { status(code: number) { status = code; return this; }, setHeader() { return this; }, json() { resolve(status); return this; } } as unknown as Response;
    (serversRouter as Router as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => resolve((err as { status?: number } | undefined)?.status ?? 500));
  }));
}

const edit = { name: "Acme", type: "acme-crm", url: "https://mcp.acme.example", httpConfigTemplate: { url: "https://mcp.acme.example/sse" } };
const CHANGES = [
  ["a delete", "approved", "delete", () => call("author", "DELETE", "/srv-1")],
  ["an edit", "approved", "update", () => call("author", "POST", "/", edit)],
  ["a rejection", "pending", "update", () => call("admin", "POST", "/publish-requests/srv-1/reject", { note: "no" })],
] as const;

beforeEach(() => {
  m.steps = [];
  m.pendingCount = 0;
  m.row = { id: "srv-1", type: "acme-crm", name: "Acme", url: "https://mcp.acme.example", custom: { orgId: "org-1", ownerUserId: "author", status: "approved", httpConfigTemplate: {}, credentialForm: [], updatedAt: new Date() } };
  m.forget.mockReset().mockImplementation(async (org: string, server: string) => void m.steps.push(`forget ${org} ${server}`));
});

describe.each(CHANGES)("%s of a custom connector", (_name, status, write, change) => {
  beforeEach(() => void Object.assign(m.row!["custom"] as Row, { status }));

  it("takes back the approved address first", async () => {
    expect(await change()).toBeLessThan(300);
    expect(m.steps).toEqual(["forget org-1 acme-crm", write]);
  });

  it.each([503, 404])("is refused with 503 and leaves the row when the data plane answers %s", async (answer) => {
    m.forget.mockRejectedValue(new DataPlaneError(answer, "no"));
    expect(await change()).toBe(503);
    expect(m.steps).toEqual([]);
  });
});

it("asks nothing for a person who may not change the connector", async () => {
  expect(await call("someone", "DELETE", "/srv-1")).toBe(404);
  expect(await call("someone", "POST", "/", edit)).toBe(403);
  expect(m.forget).not.toHaveBeenCalled();
});

it("starts a new connector without the tools of an earlier one of its type", async () => {
  m.row = {};
  expect(await call("author", "POST", "/", edit)).toBe(201);
  expect(m.steps).toEqual(["create", "clear mcp:acme-crm"]);
});

it("saves nothing an admin could never approve", async () => {
  for (const url of ["https://mcp.acme.example/caf\u00e9", "https://{{host}}.acme.example/sse"]) {
    expect(await call("author", "POST", "/", { ...edit, httpConfigTemplate: { url } }), url).toBe(400);
  }
  expect(m.steps).toEqual([]);
});

it("takes a credential header or URL parameter only as a field", async () => {
  const credentialForm = { fields: [{ name: "field" }, { name: "apiKey" }] };
  const save = (http: Row, url = edit.url) => call("author", "POST", "/", { ...edit, url, credentialForm, httpConfigTemplate: { ...edit.httpConfigTemplate, ...http } });
  for (const name of ["Authorization", "X-Api-Key", "x-acme-token", "Client-Secret", "Cookie", "Ocp-Apim-Subscription-Key"]) {
    expect(await save({ headers: { [name]: "typed" } }), name).toBe(400);
    expect(await save({ headers: { [name]: "Bearer {{field}}" } }), name).toBe(201);
  }
  expect(await save({ url: "https://mcp.acme.example/sse?api_key=typed" })).toBe(400);
  expect(await save({}, "https://mcp.acme.example/sse?token=typed")).toBe(400);
  expect(await save({ url: "https://mcp.acme.example/sse?key={{apiKey}}&region=eu", headers: { Accept: "text/event-stream", "X-Auth-Type": "oauth", "Idempotency-Key": "a" } })).toBe(201);
  expect(await save({ headers: { Authorization: "Bearer {{other}}" } })).toBe(400);
});

it("saves a definition up to 64 KB, and a new one while the person has under 50 waiting", async () => {
  expect(await call("author", "POST", "/", { ...edit, credentialForm: [{ name: "x".repeat(64 * 1024) }] })).toBe(400);
  m.row = null;
  m.pendingCount = 50;
  expect(await call("author", "POST", "/", edit)).toBe(409);
  expect(m.steps).toEqual([]);
});

describe("an approval", () => {
  const approve = () => call("admin", "POST", "/publish-requests/srv-1/approve");
  // An address, so nothing is looked up.
  const template = { url: "https://203.0.114.1/{{workspace}}/sse", headers: { Authorization: "Bearer {{token}}" } };
  const pending = (httpConfigTemplate: Row) => void Object.assign(m.row!["custom"] as Row, { status: "pending", httpConfigTemplate });
  beforeEach(() => {
    m.row!["url"] = "";
    m.passkey.mockReset().mockImplementation(async (_req: Request, action: string, target: string) => void m.steps.push(`${action} ${target}`));
  });

  it("asks the passkey for the URL and headers of the row", async () => {
    pending(template);
    expect(await approve()).toBe(200);
    expect(m.steps).toEqual([`mcp-connector-approve ${await connectorApprovalTarget("acme-crm", template)}`, "approve"]);
  });

  it("is refused without a passkey for a URL whose host a field could change", async () => {
    pending({ ...template, url: "https://203.0.113.0{{x}}/" });
    expect(await approve()).toBe(400);
    expect(m.steps).toEqual([]);
  });
});
