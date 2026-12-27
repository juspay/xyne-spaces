/** The /ask relay: it takes only sealed input, from a signed-in member, and passes the answer on as it came. */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const plane = vi.hoisted(() => ({ ask: vi.fn(), intakeKey: vi.fn() }));
const catalog = vi.hoisted(() => vi.fn());
vi.mock("../lib/data-plane.js", async (orig) => ({
  ...(await orig<typeof import("../lib/data-plane.js")>()),
  askForBrowser: plane.ask,
  credentialIntakeKey: plane.intakeKey,
}));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: catalog }));
vi.mock("../db.js", () => ({ prisma: {}, asSealedImport: (fn: () => unknown) => fn() }));
vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
}));

const { runAs } = await import("../acl/principal.js");
const { DataPlaneError } = await import("../lib/data-plane.js");
const { askRouter } = await import("./ask.js");

type Row = Record<string, unknown>;
const person = (orgId?: string): Principal => ({ kind: "user", userId: "user-a", ids: ["user-a"], orgId });
const b64 = (bytes: number) => randomBytes(bytes).toString("base64url");
const point = (() => {
  const { x, y } = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  return Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]).toString("base64url");
})();
const body = (over: Row = {}): Row => ({
  task: "write-prompt",
  input: { keyId: "ck_1", epk: point, sealed: b64(64) },
  key: { id: `bk_${b64(16)}`, publicKey: point },
  deviceSignature: `dev_1.${b64(32)}.${b64(64)}`,
  ...over,
});

function call(p: Principal, method: string, url: string, sent?: unknown): Promise<{ status: number; body: Row }> {
  return new Promise((resolve) => {
    let status = 200;
    const headers = p.kind === "service" ? {} : { "x-user-id": p.userId, "x-org-id": p.orgId };
    const req = { method, url, originalUrl: url, headers, body: sent, query: {} } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json(payload: Row) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    runAs(p, () => (askRouter as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void }).handle(req, res, (err?: unknown) => {
      const { status: code = 404, message, code: reason } = (err ?? {}) as { status?: number; message?: string; code?: string };
      resolve({ status: code, body: { error: message, code: reason } });
    }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  plane.intakeKey.mockResolvedValue({ keyId: "ck_1", publicKey: point });
  plane.ask.mockResolvedValue({ epk: "e", items: { "ask/1": "sealed" } });
});

describe("POST /ask", () => {
  it("relays the sealed input as it came, for the signed-in person, and the answer unread", async () => {
    const sent = body();
    expect(await call(person("org-1"), "POST", "/", sent)).toEqual({ status: 200, body: { success: true, data: { epk: "e", items: { "ask/1": "sealed" } } } });
    expect(plane.ask).toHaveBeenCalledWith({ userId: "user-a", orgId: "org-1" }, sent);
  });

  it.each([
    ["an input in plain words", body({ input: { intent: "write me a prompt" } })],
    ["a plain field next to the sealed ones", body({ input: { keyId: "ck_1", epk: point, sealed: b64(64), intent: "words" } })],
    ["a plain field in the body", body({ intent: "words" })],
    ["a catalog from the browser", body({ task: "suggest-tools", context: { subagents: [] } })],
    ["a task that isn't listed", body({ task: "anything" })],
    ["no signature", body({ deviceSignature: undefined })],
  ])("refuses %s", async (_what, sent) => {
    expect((await call(person("org-1"), "POST", "/", sent)).status).toBe(400);
    expect(plane.ask).not.toHaveBeenCalled();
  });

  it("takes only a person in an org", async () => {
    const service: Principal = { kind: "service", name: "xyne-claw" };
    const run: Principal = { kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s", agentSlug: "a" };
    for (const p of [service, run, person()]) {
      expect((await call(p, "POST", "/", body())).status).toBeGreaterThanOrEqual(400);
      expect((await call(p, "GET", "/intake")).status).toBeGreaterThanOrEqual(400);
    }
    expect(plane.ask).not.toHaveBeenCalled();
    expect(plane.intakeKey).not.toHaveBeenCalled();
  });

  it("adds the org's tools to suggest-tools only", async () => {
    const t = { name: "list_issues", description: "d", riskLevel: "read", slug: "x" };
    catalog.mockResolvedValue({ subagents: [{ name: "triage", description: "d", tools: [] }], integrations: [{ slug: "github", label: "GitHub", readTools: [t], writeTools: [] }], customGroups: [] });
    await call(person("org-1"), "POST", "/", body({ task: "suggest-tools" }));
    expect(catalog).toHaveBeenCalledWith("org-1");
    expect(plane.ask.mock.calls[0]![1]).toMatchObject({
      context: {
        subagents: [{ name: "triage", description: "d" }],
        integrations: [{ slug: "github", label: "GitHub", readTools: [{ name: "list_issues", description: "d", riskLevel: "read" }], writeTools: [] }],
      },
    });
  });

  it("sends the start of a long description, whole characters only", async () => {
    const t = { name: "list", description: `  ${"a".repeat(199)}😀😀`, riskLevel: "read" };
    catalog.mockResolvedValue({ subagents: [{ name: "s", description: "b".repeat(5000), tools: [] }], integrations: [{ slug: "g", label: "G", readTools: [t], writeTools: [t] }], customGroups: [] });
    await call(person("org-1"), "POST", "/", body({ task: "suggest-tools" }));
    const cut = { ...t, description: `${"a".repeat(199)}😀` };
    expect((plane.ask.mock.calls[0]![1] as Row)["context"]).toEqual({
      subagents: [{ name: "s", description: "b".repeat(200) }],
      integrations: [{ slug: "g", label: "G", readTools: [cut], writeTools: [cut] }],
    });
  });

  it("says in words what the data plane refused, with its reason as the code", async () => {
    plane.ask.mockRejectedValue(new DataPlaneError(429, "data plane /v1/ask 429: ask-busy", "ask-busy"));
    expect(await call(person("org-1"), "POST", "/", body())).toEqual({ status: 429, body: { error: "Your earlier request is still running. Try again when it is done.", code: "ask-busy" } });
    plane.ask.mockRejectedValue(new DataPlaneError(502, "data plane /v1/ask 502: provider-error", "provider-error"));
    expect((await call(person("org-1"), "POST", "/", body())).body["error"]).toBe("The model did not answer. Try again in a moment.");
  });
});

describe("GET /ask/intake", () => {
  it("names the key, the org and the person the browser seals for, and asks again once the key changed", async () => {
    const named = { status: 200, body: { success: true, data: { keyId: "ck_1", publicKey: point, org: "org-1", user: "user-a" } } };
    plane.ask.mockRejectedValueOnce(new DataPlaneError(409, "data plane /v1/ask 409: intake-key-changed", "intake-key-changed"));
    expect((await call(person("org-1"), "POST", "/", body())).status).toBe(409);
    expect(await call(person("org-1"), "GET", "/intake")).toEqual(named);
    expect(await call(person("org-1"), "GET", "/intake")).toEqual(named);
    expect(plane.intakeKey).toHaveBeenCalledTimes(1);
    plane.ask.mockRejectedValueOnce(new DataPlaneError(409, "data plane /v1/ask 409: intake-key-changed", "intake-key-changed"));
    await call(person("org-1"), "POST", "/", body());
    await call(person("org-1"), "GET", "/intake");
    expect(plane.intakeKey).toHaveBeenCalledTimes(2);
  });
});
