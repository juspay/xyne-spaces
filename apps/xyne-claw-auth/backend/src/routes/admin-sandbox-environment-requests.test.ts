import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testOrgTokenBox } from "../lib/sandbox-environment/test-fixtures.js";

const calls = vi.hoisted(() => ({ approve: [] as unknown[][], reject: [] as unknown[][], submit: [] as unknown[][], prepare: [] as unknown[][], files: [] as unknown[][], passkey: [] as unknown[][], list: [] as unknown[][], detail: [] as unknown[][], replace: [] as unknown[][], copy: [] as unknown[][], orgs: [] as unknown[][], tokens: [] as unknown[][] }));
const REQUEST_ID = vi.hoisted(() => "0b9f3a52-1111-4222-8333-444455556666");
/** What the person who asks signed, as their browser sends it. */
const ASK = { hash: "0".repeat(64), deviceSignature: "TEST-ONLY-signature" };
const view = { orgTokens: {} as Record<string, string>, id: "req-1", name: "acme-web", workspaceId: "ws_1", requestedBy: { id: "asker" }, filesFingerprint: "f".repeat(64), files: [] };

vi.mock("../lib/sandbox-environment/requests.js", async (importOriginal) => ({
  // the body's own check is the real one
  requestBody: (await importOriginal<typeof import("../lib/sandbox-environment/requests.js")>()).requestBody,
  editBody: (await importOriginal<typeof import("../lib/sandbox-environment/requests.js")>()).editBody,
  replacementBody: (await importOriginal<typeof import("../lib/sandbox-environment/requests.js")>()).replacementBody,
  // made for the signed-in admin: the data plane's list of the org's git tokens is read for them, with their passkey for it
  requestStoreOf: (admin: { org: string; user: string }, orgTokensPasskey: unknown) => ({ clawOrg: admin.org, admin, orgTokensPasskey }),
  orgChoices: vi.fn(async (...args: unknown[]) => (calls.orgs.push(args), { requestId: REQUEST_ID, orgs: [{ org: "github.com/acme", state: "missing" }], refused: [] })),
  orgTokenList: vi.fn(async (...args: unknown[]) => (calls.tokens.push(args), { orgs: [], setUpByHand: ["github.com/by-hand-org"] })),
  submitReplacement: vi.fn(async (...args: unknown[]) => (calls.replace.push(args), { ...view, kind: "org-token", name: "github.com/acme" })),
  approveRequest: vi.fn(async (...args: unknown[]) => (calls.approve.push(args), view)),
  rejectRequest: vi.fn(async (...args: unknown[]) => (calls.reject.push(args), view)),
  submitRequest: vi.fn(async (...args: unknown[]) => (calls.submit.push(args), view)),
  listRequests: vi.fn(async (...args: unknown[]) => (calls.list.push(args), [view])),
  requestDetail: vi.fn(async (...args: unknown[]) => (calls.detail.push(args), { ...view, preview: null })),
  prepareApproval: vi.fn(async (...args: unknown[]) => (calls.prepare.push(args), { approval: { settings: { requestId: "req-1" } } })),
  downloadFiles: vi.fn(async (...args: unknown[]) => (calls.files.push(args), {
    row: { key: "acme-web", filesFingerprint: "f".repeat(64), reviewedAt: new Date("2026-12-14T00:00:00Z"), updatedAt: new Date("2026-12-14T00:00:00Z") },
    files: [{ path: "acme-web/PersistentVolumeClaim.acme-web-golden-pvc.yaml", content: "kind: PersistentVolumeClaim\n", sha256: "0".repeat(64) }],
  })),
}));
vi.mock("../lib/sandbox-environment/platform.js", async (importOriginal) => ({ ...((await importOriginal()) as Record<string, unknown>), loadSandboxEnvironmentPlatform: vi.fn(async () => "PLATFORM") }));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  copySandboxOrgToken: vi.fn(async (...args: unknown[]) => (calls.copy.push(args), { org: "github.com/acme", file: "org-test.github.com.acme.kms", content: "VEVTVCBPTkxZ", version: 2 })),
}));
const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async (entry: Record<string, unknown>) => void audits.push(entry)) }));
// the passkey's check is the data plane's, in the call that approves or gives the files (admin-sandbox-environment-requests
// .passkey.test.ts); here: that each route hands the proof on, and never asks claw-auth's own check
vi.mock("../lib/admin-passkey.js", () => ({
  requireAdminPasskey: vi.fn(async (_req: unknown, ...args: unknown[]) => void calls.passkey.push(args)),
  adminPasskeyActor: vi.fn(async (req: { headers: Record<string, unknown> }) => {
    const { HttpError } = await import("../lib/http.js");
    const proof = req.headers["x-claw-admin-passkey"];
    if (typeof proof !== "string") throw new HttpError(403, "admin-passkey-required");
    return { actor: { org: String(req.headers["x-passkey-org"] ?? "org-test"), user: String(req.headers["x-user-id"]) }, passkey: { challenge: proof } };
  }),
  orgTokensPasskeyOf: vi.fn((req: { headers: Record<string, unknown> }) => {
    const proof = req.headers["x-claw-org-tokens-passkey"];
    return typeof proof === "string" ? { challenge: proof } : null;
  }),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) }));
// the org admins the guard (acl/policies/org.ts admin) finds; "member" is in the org and no admin of it
const ADMINS = vi.hoisted(() => new Set(["admin:org-test", "asker:org-test"]));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isOrgAdmin: vi.fn(async (userId: string, orgId: string | undefined) => ADMINS.has(`${userId}:${orgId}`)),
}));

const { adminSandboxEnvironmentRequestsRouter } = await import("./admin-sandbox-environment-requests.js");
const { errorMiddleware } = await import("../lib/http.js");
const { enterAs } = await import("../acl/principal.js");

/**
 * Stand-in for requireAuth: the person the session names (x-user-id), in its org (x-org-id), as the guard's principal.
 * With no person there is none, and the guard answers 403 (in the app requireAuth answers 401 before it).
 */
const asSession: express.RequestHandler = (req, _res, next) => {
  const userId = req.headers["x-user-id"];
  const orgId = req.headers["x-org-id"];
  if (typeof userId !== "string" || !userId) return next();
  enterAs(req, { kind: "user", userId, ids: [userId], orgId: typeof orgId === "string" && orgId ? orgId : undefined }, next);
};

describe("sandbox environment request routes", () => {
  let base = "";
  /** The same routes for a service's principal (Spaces), which no route here takes. */
  let asSpaces = "";
  let close: () => void;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/requests", asSession, adminSandboxEnvironmentRequestsRouter);
    app.use("/as-spaces", (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-spaces" }, next), adminSandboxEnvironmentRequestsRouter);
    app.use(errorMiddleware);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/requests`;
    asSpaces = `http://127.0.0.1:${(server.address() as AddressInfo).port}/as-spaces`;
    close = () => server.close();
  });
  afterAll(() => close());
  beforeEach(() => {
    calls.approve.length = 0;
    calls.reject.length = 0;
    calls.submit.length = 0;
    calls.prepare.length = 0;
    calls.files.length = 0;
    calls.passkey.length = 0;
    calls.list.length = 0;
    calls.detail.length = 0;
    calls.replace.length = 0;
    calls.copy.length = 0;
    calls.orgs.length = 0;
    calls.tokens.length = 0;
    audits.length = 0;
  });

  /**
   * What a route works on: the requests, profiles and tokens of the session's org, for the signed-in admin `user`, with
   * their passkey for the org's list of git tokens when the request carried one.
   */
  const storeFor = (user: string, orgTokensPasskey: unknown = null) => ({ clawOrg: "org-test", admin: { org: "org-test", user }, orgTokensPasskey });
  const STORE = storeFor("admin");
  const ORG = { "x-org-id": "org-test" };
  const PROOF = { "x-claw-admin-passkey": "TEST-ONLY-proof" };
  /** The passkey for reading the org's list of git tokens, in its own header. */
  const LIST_PROOF = { "x-claw-org-tokens-passkey": "TEST-ONLY-list-proof" };
  const LISTED = storeFor("admin", { challenge: "TEST-ONLY-list-proof" });
  const who = { actor: { org: "org-test", user: "admin" }, passkey: { challenge: "TEST-ONLY-proof" } };
  const post = (path: string, body: unknown, userId: string | null = "admin", headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...ORG, ...(userId ? { "x-user-id": userId } : {}), ...headers },
      body: JSON.stringify(body),
    });

  it("prepares an approval for the signed-in admin, never cached", async () => {
    const res = await post("/req-1/approval", { fields: { name: "evil" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { data: unknown }).data).toEqual({ approval: { settings: { requestId: "req-1" } } });
    expect(calls.prepare).toEqual([[STORE, "PLATFORM", "admin", "req-1"]]);
    expect((await post("/req-1/approval", {}, null)).status).toBe(403);
    expect(calls.prepare).toHaveLength(1);
  });

  it("approves by id, relaying the admin's passkey to the data plane (which checks it): nothing in the body is read", async () => {
    const res = await post("/req-1/approve", { fields: { name: "evil" }, workspaceId: "other", files: ["x"], config: { template: "any" } }, "admin", PROOF);
    expect(res.status).toBe(200);
    // claw-auth does not check it itself: the data plane does, in the call that approves
    expect(calls.passkey).toEqual([]);
    expect(calls.approve).toEqual([[STORE, "PLATFORM", who, "req-1"]]);
  });

  it("hands each route the passkey for the org's list of git tokens when the request carries one, beside the action's own", async () => {
    expect((await post("/req-1/approval", {}, "admin", LIST_PROOF)).status).toBe(200);
    expect((await post("/req-1/approve", {}, "admin", { ...PROOF, ...LIST_PROOF })).status).toBe(200);
    expect((await post("/orgs", { repos: ["https://github.com/acme/web.git"] }, "admin", LIST_PROOF)).status).toBe(200);
    expect((await fetch(`${base}/org-tokens`, { headers: { ...ORG, "x-user-id": "admin", ...LIST_PROOF } })).status).toBe(200);
    expect((await fetch(`${base}/req-1`, { headers: { ...ORG, "x-user-id": "admin", ...LIST_PROOF } })).status).toBe(200);
    expect([calls.prepare[0]![0], calls.approve[0]![0], calls.approve[0]![2], calls.orgs[0]![0], calls.tokens[0]![0], calls.detail[0]![0]]).toEqual([LISTED, LISTED, who, LISTED, LISTED, LISTED]);
  });

  it("keeps no copy of what was read with the passkey for the list: the token list and a request's detail are never cached", async () => {
    for (const path of ["/org-tokens", "/req-1"]) {
      const res = await fetch(`${base}${path}`, { headers: { ...ORG, "x-user-id": "admin", ...LIST_PROOF } });
      expect([res.status, res.headers.get("cache-control")], path).toEqual([200, "no-store"]);
    }
  });

  it("does not approve without a passkey", async () => {
    expect((await post("/req-1/approve", {}, "admin")).status).toBe(403);
    expect(calls.approve).toEqual([]);
  });

  it("rejects by id with only the note, relaying the admin's passkey to the data plane (which checks it)", async () => {
    await post("/req-1/reject", { note: "use the shared one", fields: { name: "evil" } }, "admin", PROOF);
    expect(calls.reject).toEqual([[STORE, "PLATFORM", "admin", "req-1", "use the shared one", expect.any(Function)]]);
    // the data plane drops the request's ask and git tokens for the signed-in admin, with their passkey
    expect(await (calls.reject[0]![5] as () => Promise<unknown>)()).toEqual(who);
    expect(calls.passkey).toEqual([]);
  });

  it("does not reject, or withdraw, without a passkey", async () => {
    for (const user of ["admin", "asker"]) {
      const res = await post("/req-1/reject", {}, user);
      expect([res.status, ((await res.json()) as { error?: string }).error]).toEqual([403, "admin-passkey-required"]);
    }
    expect(calls.reject).toEqual([]);
  });

  it("submits the fields under the caller's own id, as they signed them, and refuses anything else in the body", async () => {
    const body = { fields: { name: "acme-web" }, requestId: REQUEST_ID, ask: ASK };
    await post("/", body, "asker");
    expect(calls.submit).toEqual([[storeFor("asker"), "PLATFORM", "asker", { name: "acme-web" }, { actor: { org: "org-test", user: "asker" }, requestId: REQUEST_ID, ask: ASK, tokens: [] }]]);
    expect((await post("/", { ...body, requestedByUserId: "someone-else" }, "asker")).status).toBe(400);
    expect((await post("/", { fields: { name: "acme-web" } }, "asker")).status).toBe(400);
    expect(calls.submit).toHaveLength(1);
  });

  it("takes no keys: a body with a key, or a box of one, is refused by name and never repeated", async () => {
    const credentialKeys = { llm: { keyId: "intake-1", epk: "TEST-ONLY-epk", sealed: "TEST-ONLY-box", deviceSignature: "TEST-ONLY-signature" } };
    for (const body of [{ fields: { name: "acme-web" }, credentialKeys }, { fields: { name: "acme-web" }, credentialValues: { llm: "TEST-ONLY-plain" } }, { fields: { name: "acme-web" }, sealedCredentials: { llm: "x" } }]) {
      const res = await post("/", body, "asker");
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).toContain("the only keys it takes are git org tokens, encrypted in the browser");
      expect(text).not.toContain("TEST-ONLY-plain");
      expect(text).not.toContain("TEST-ONLY-box");
    }
    expect(calls.submit).toEqual([]);
  });

  const TOKEN = { org: "github.com/acme", box: testOrgTokenBox("one"), deviceSignature: "TEST-ONLY-signature" };

  it("says which git orgs need a token, never cached; and gives no key to encrypt one to, which comes with the dashboard", async () => {
    const repos = ["https://github.com/acme/web.git"];
    const res = await post("/orgs", { repos }, "asker");
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    expect(data).toMatchObject({ requestId: REQUEST_ID, orgs: [{ org: "github.com/acme", state: "missing" }] });
    expect(Object.keys(data).filter((key) => !["requestId", "orgs", "refused"].includes(key))).toEqual([]);
    expect(calls.orgs).toEqual([[storeFor("asker"), "PLATFORM", repos, false]]);
    expect((await post("/orgs", { repos, forEdit: "yes" }, "asker")).status).toBe(400);
    for (const body of [{}, { repos: "x" }, { repos: [1] }, { repos: Array.from({ length: 21 }, () => "x") }, { repos: ["x".repeat(513)] }]) expect((await post("/orgs", body, "asker")).status).toBe(400);
    expect((await post("/orgs", { repos }, null)).status).toBe(403);
    expect(calls.orgs).toHaveLength(1);
  });

  it("hands git org tokens on in their boxes for the signed-in person, and writes none to the audit log", async () => {
    const orgTokens = [TOKEN];
    expect((await post("/", { fields: { name: "acme-web" }, requestId: REQUEST_ID, ask: ASK, orgTokens }, "asker")).status).toBe(200);
    expect(calls.submit).toEqual([[storeFor("asker"), "PLATFORM", "asker", { name: "acme-web" }, { actor: { org: "org-test", user: "asker" }, requestId: REQUEST_ID, ask: ASK, tokens: orgTokens }]]);
    expect((await post("/org-tokens/replace", { ...TOKEN, requestId: REQUEST_ID }, "asker")).status).toBe(200);
    expect(calls.replace).toEqual([[storeFor("asker"), "PLATFORM", "asker", { actor: { org: "org-test", user: "asker" }, requestId: REQUEST_ID, ...TOKEN }]]);
    expect(audits.map((entry) => entry["eventType"])).toEqual(["SANDBOX_ENVIRONMENT_REQUESTED", "SANDBOX_ENVIRONMENT_REQUESTED"]);
    expect(JSON.stringify(audits)).not.toContain(TOKEN.box);
    expect((await post("/org-tokens/replace", { ...TOKEN, requestId: REQUEST_ID }, null)).status).toBe(403);
    expect((await post("/org-tokens/replace", { org: "github.com/acme", requestId: REQUEST_ID, value: "TEST-ONLY-plain" }, "asker")).status).toBe(400);
    expect(calls.replace).toHaveLength(1);
  });

  it("copies an org's token for the gateway only with a passkey, which it hands on; audited, never cached", async () => {
    expect((await post("/org-tokens/copy", { org: "github.com/acme" })).status).toBe(403);
    for (const org of [undefined, "acme", "github.com/../x", "github.com/~someone"]) expect((await post("/org-tokens/copy", { org }, "admin", PROOF)).status).toBe(400);
    expect([calls.copy, audits]).toEqual([[], []]);
    const res = await post("/org-tokens/copy", { org: "github.com/acme" }, "admin", PROOF);
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await res.json()).toMatchObject({ data: { org: "github.com/acme", file: "org-test.github.com.acme.kms", content: "VEVTVCBPTkxZ", version: 2 } });
    expect(calls.copy).toEqual([[{ ...who, org: "github.com/acme" }]]);
    expect(audits).toEqual([expect.objectContaining({ eventType: "SANDBOX_ORG_TOKEN_COPIED", actorUserId: "admin", metadata: { kind: "sandboxOrgToken", org: "github.com/acme", version: 2 } })]);
    expect(JSON.stringify(audits)).not.toContain("VEVTVCBPTkxZ");
    expect(calls.passkey).toEqual([]);
  });

  it("lists the org tokens for a signed-in user, not as a request named 'org-tokens'", async () => {
    const res = await fetch(`${base}/org-tokens`, { headers: { ...ORG, "x-user-id": "admin" } });
    expect(await res.json()).toMatchObject({ data: { orgs: [], setUpByHand: ["github.com/by-hand-org"] } });
    // read for the signed-in admin, never for claw-auth itself
    expect(calls.tokens).toEqual([[STORE, "PLATFORM"]]);
    expect(calls.detail).toEqual([]);
    expect((await fetch(`${base}/org-tokens`, { headers: ORG })).status).toBe(403);
  });

  it("asks the list and the detail for the signed-in viewer (each request then says whether they asked for it), never for a viewer from the query", async () => {
    const get = (path: string, userId: string | null) => fetch(`${base}${path}`, { headers: { ...ORG, ...(userId ? { "x-user-id": userId } : {}) } });
    expect((await get("/?status=pending&viewer=someone-else", "admin")).status).toBe(200);
    expect((await get("/req-1?viewer=someone-else", "asker")).status).toBe(200);
    expect(calls.list).toEqual([[STORE, "admin", "pending"]]);
    expect(calls.detail).toEqual([[storeFor("asker"), "PLATFORM", "req-1", "asker"]]);
    expect((await get("/", null)).status).toBe(403);
    expect((await get("/req-1", null)).status).toBe(403);
    expect([calls.list.length, calls.detail.length]).toEqual([1, 1]);
  });

  it("refuses a session with no org, and a passkey of a session of another org", async () => {
    // with no org the person is no org admin: the guard answers 404
    for (const path of ["/", "/req-1/approval", "/req-1/approve", "/req-1/reject", "/orgs", "/org-tokens/replace", "/org-tokens/copy"]) {
      const body = path === "/orgs" ? { repos: ["https://github.com/acme/web.git"] } : path === "/org-tokens/replace" ? { ...TOKEN, requestId: REQUEST_ID } : path === "/org-tokens/copy" ? { org: "github.com/acme" } : path === "/" ? { fields: {}, requestId: REQUEST_ID, ask: ASK } : {};
      expect([path, (await post(path, body, "admin", { ...PROOF, "x-org-id": "" })).status]).toEqual([path, 404]);
    }
    for (const path of ["/req-1/approve", "/req-1/reject", "/org-tokens/copy"]) expect((await post(path, { org: "github.com/acme" }, "admin", { ...PROOF, "x-passkey-org": "org-other" })).status).toBe(403);
    expect((await fetch(`${base}/req-1/files`, { headers: { ...ORG, "x-user-id": "admin", ...PROOF, "x-passkey-org": "org-other" } })).status).toBe(403);
    expect(Object.values(calls).flat()).toEqual([]);
  });

  it("takes only an admin of the session's own org (the guard): a member is refused 404, a service 403, and nothing is asked", async () => {
    const routes = (adminSandboxEnvironmentRequestsRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack.flatMap((layer) => (layer.route ? [layer.route] : []));
    for (const route of routes) {
      const method = Object.keys(route.methods)[0]!.toUpperCase();
      const path = route.path.replace(":id", "req-1").replace(":key", "acme-web");
      const send = (url: string, userId: string) => fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", ...ORG, "x-user-id": userId, ...PROOF }, ...(method === "GET" ? {} : { body: JSON.stringify({ org: "github.com/acme", repos: [] }) }) });
      expect([method, path, (await send(base, "member")).status]).toEqual([method, path, 404]);
      expect([method, path, (await send(asSpaces, "admin")).status]).toEqual([method, path, 403]);
    }
    expect(Object.values(calls).flat()).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("refuses a call with no signed-in user", async () => {
    expect((await post("/req-1/approve", {}, null)).status).toBe(403);
    expect((await post("/", { fields: {}, requestId: REQUEST_ID, ask: ASK }, null)).status).toBe(403);
    expect(calls.approve).toEqual([]);
    expect(calls.submit).toEqual([]);
  });

  it("gives the files only with the admin's passkey, which it hands on to the data plane's call that gives them", async () => {
    for (const path of ["/req-1/files", "/req-1/files.tar"]) {
      expect((await fetch(`${base}${path}`, { headers: { ...ORG, "x-user-id": "admin" } })).status).toBe(403);
      expect(calls.files).toEqual([]);
      const res = await fetch(`${base}${path}`, { headers: { ...ORG, "x-user-id": "admin", ...PROOF } });
      expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
      expect(calls.files).toEqual([[STORE, who, "req-1"]]);
      calls.files.length = 0;
    }
    expect(calls.passkey).toEqual([]);
  });

  it("gives the files as one tar download, never cached", async () => {
    const res = await fetch(`${base}/req-1/files.tar`, { headers: { ...ORG, "x-user-id": "admin", ...PROOF } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-tar");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="acme-web-sandbox-environment.tar"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 100).toString("utf8").replace(/\0.*$/, "")).toBe("PersistentVolumeClaim.acme-web-golden-pvc.yaml");
  });
});
