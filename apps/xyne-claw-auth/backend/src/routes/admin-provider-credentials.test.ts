/** Adopting an agent's own key into the org's shared credential, against the real database rules. */
import type { Request, Response, Router } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));
const plane = vi.hoisted(() => ({ copyCredential: vi.fn() }));

vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] ||= Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString("hex");
});
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  // A transaction that throws leaves the tables as they were.
  const $transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    const before = structuredClone(state.tables);
    try {
      return await fn(db.client);
    } catch (err) {
      state.tables = before;
      throw err;
    }
  };
  return { prisma: new Proxy(db.client, { get: (c, name) => (name === "$transaction" ? $transaction : Reflect.get(c, name)) }) };
});
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), copyCredential: plane.copyCredential }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isAgentAdmin: vi.fn(async () => true),
  requireAgentAdmin: (_req: Request, _res: Response, next: () => void) => next(),
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
}));

const { runAs } = await import("../acl/principal.js");
const { adminRouter } = await import("./admin.js");
const { rowWriter } = await import("../lib/model-credential-rows.js");

function adoptAs(userId: string, body: Row): Promise<{ status: number; body: Row }> {
  return runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => new Promise<{ status: number; body: Row }>((resolve, reject) => {
    let status = 200;
    const url = "/provider-credentials/shared-1/adopt";
    const req = { method: "POST", url, originalUrl: url, headers: { "x-user-id": userId, "x-org-id": "org-1" }, body, query: {} } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json(payload: Row) { resolve({ status, body: payload }); return this; },
    } as unknown as Response;
    (adminRouter as Router as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err && typeof err === "object" && "status" in err ? resolve({ status: (err as { status: number }).status, body: {} }) : reject(err ?? new Error("unrouted"))));
  }));
}

const shared = () => state.tables["SharedProviderCredential"]![0]!;
const agentRow = () => state.tables["AgentProviderCredentials"]![0]!;
const signed = { agentId: "agent-1", deviceSignature: "sig" };
/** A token refresh the data plane stores for `sub`'s shared credential. */
const storeFor = (sub: string) => runAs({ kind: "service", name: "xyne-claw-data-plane" }, () => rowWriter({ org: "org-1", sub, path: "creds/shared/shared-1" }));
const refreshed = { encryptedKey: "refreshed-key", iv: null, authTag: null, facts: {} };

beforeEach(() => {
  vi.clearAllMocks();
  plane.copyCredential.mockResolvedValue({ ciphertext: "key-for-admin-2", facts: { account: "acct-2" } });
  state.tables = {
    Agent: [{ id: "agent-1", orgId: "org-1", slug: "helper" }],
    SharedProviderCredential: [{ id: "shared-1", orgId: "org-1", provider: "codex", name: "Team", ownerUserId: "admin-1", encryptedKey: "key-for-admin-1", iv: null, authTag: null, facts: { account: "acct-1" }, authType: "api_key" }],
    AgentProviderCredentials: [{ agentId: "agent-1", provider: "codex", encryptedKey: "agent-key", iv: null, authTag: null, sharedCredentialId: null, authType: "oauth_token", model: "m1", reasoningEffort: "high" }],
  };
});

describe("POST /admin/provider-credentials/:id/adopt", () => {
  it("answers what to sign and changes nothing until it is signed", async () => {
    const before = structuredClone(state.tables);
    const got = await adoptAs("admin-2", { agentId: "agent-1" });
    expect(got.body["data"]).toEqual({ needsSignature: true, sharedId: "shared-1", sign: { op: "share", from: "creds/agent/codex", fromAgent: "agent-1", to: "creds/shared/shared-1" } });
    expect(plane.copyCredential).not.toHaveBeenCalled();
    expect(state.tables).toEqual(before);
  });

  it("stores the new owner, their key and the agent's binding together", async () => {
    expect((await adoptAs("admin-2", signed)).status).toBe(200);
    expect(plane.copyCredential).toHaveBeenCalledWith(
      { orgId: "org-1", userId: "admin-2" },
      { org: "org-1", user: "agent", agent: "agent-1", path: "creds/agent/codex" },
      { org: "org-1", user: "admin-2", path: "creds/shared/shared-1" },
      "sig",
    );
    expect(shared()).toMatchObject({ ownerUserId: "admin-2", encryptedKey: "key-for-admin-2", facts: { account: "acct-2" }, authType: "oauth_token" });
    expect(agentRow()).toMatchObject({ sharedCredentialId: "shared-1", encryptedKey: null, model: "m1", reasoningEffort: "high" });
  });

  it("changes nothing when the copy fails", async () => {
    const before = structuredClone(state.tables);
    plane.copyCredential.mockRejectedValue(Object.assign(new Error("no"), { status: 403 }));
    expect((await adoptAs("admin-2", signed)).status).toBe(403);
    expect(state.tables).toEqual(before);
  });

  it("is a conflict that stores no copy when the agent's key was refreshed meanwhile", async () => {
    plane.copyCredential.mockImplementation(async () => {
      agentRow()["encryptedKey"] = "agent-key-refreshed";
      return { ciphertext: "key-for-admin-2", facts: {} };
    });
    expect((await adoptAs("admin-2", signed)).status).toBe(409);
    expect(shared()).toMatchObject({ ownerUserId: "admin-1", encryptedKey: "key-for-admin-1" });
    expect(agentRow()).toMatchObject({ sharedCredentialId: null, encryptedKey: "agent-key-refreshed" });
  });

  it("is a conflict when another admin adopted it meanwhile", async () => {
    plane.copyCredential.mockImplementation(async () => {
      Object.assign(shared(), { ownerUserId: "admin-3", encryptedKey: "key-for-admin-3" });
      return { ciphertext: "key-for-admin-2", facts: {} };
    });
    expect((await adoptAs("admin-2", signed)).status).toBe(409);
    expect(shared()).toMatchObject({ ownerUserId: "admin-3", encryptedKey: "key-for-admin-3" });
    expect(agentRow()).toMatchObject({ sharedCredentialId: null, encryptedKey: "agent-key" });
  });

  it("replaces a refresh stored for the previous owner before it, and outlasts one stored after it", async () => {
    const late = (await storeFor("admin-1"))!;
    plane.copyCredential.mockImplementation(async () => {
      const early = (await storeFor("admin-1"))!;
      expect(await runAs({ kind: "service", name: "xyne-claw-data-plane" }, () => early(refreshed))).toBe(true);
      return { ciphertext: "key-for-admin-2", facts: {} };
    });
    expect((await adoptAs("admin-2", signed)).status).toBe(200);
    expect(await runAs({ kind: "service", name: "xyne-claw-data-plane" }, () => late(refreshed))).toBe(false);
    expect(shared()).toMatchObject({ ownerUserId: "admin-2", encryptedKey: "key-for-admin-2" });
  });

  it("a refresh of the agent's own key stored after it is left out", async () => {
    const dataPlane = { kind: "service", name: "xyne-claw-data-plane" } as const;
    agentRow()["agent"] = { orgId: "org-1" }; // the in-memory database reads no includes
    const late = (await runAs(dataPlane, () => rowWriter({ org: "org-1", sub: "agent", agt: "agent-1", path: "creds/agent/codex" })))!;
    expect((await adoptAs("admin-2", signed)).status).toBe(200);
    expect(await runAs(dataPlane, () => late(refreshed))).toBe(false);
    expect(agentRow()).toMatchObject({ sharedCredentialId: "shared-1", encryptedKey: null });
  });
});
