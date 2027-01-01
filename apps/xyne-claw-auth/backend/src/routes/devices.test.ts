import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import type { VerifiedUser } from "../middleware/require-auth.js";

const mocks = vi.hoisted(() => ({
  verifiedUser: vi.fn<(req: Request) => VerifiedUser | undefined>(),
  deviceCall: vi.fn(),
  bindClawUserInSpaces: vi.fn(),
  appProfile: { workspaceId: "ws-1", config: {} as unknown },
}));

vi.mock("../middleware/require-auth.js", () => ({ verifiedUser: mocks.verifiedUser }));
vi.mock("../lib/data-plane.js", () => ({
  DataPlaneError: class DataPlaneError extends Error {},
  deviceCall: mocks.deviceCall,
}));
vi.mock("../lib/spaces-agent-client.js", () => ({
  SpacesAgentError: class SpacesAgentError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
  bindClawUserInSpaces: mocks.bindClawUserInSpaces,
}));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    sandboxRepoConfig: { findUnique: vi.fn(async ({ where }: { where: { orgId_key: { orgId: string; key: string } } }) => (where.orgId_key.key === "app" ? mocks.appProfile : null)) },
    agent: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; orgId: string } }) =>
        where.id === "agent-5" && where.orgId === "org-1" ? { id: "agent-5" } : null),
    },
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { devicesRouter } from "./devices.js";
import { SpacesAgentError } from "../lib/spaces-agent-client.js";
import { runAs, type Principal } from "../acl/principal.js";

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
type RouterLayer = { route?: { path: string; stack: Array<{ handle: Handle }> } };
const handles = (devicesRouter as unknown as { stack: RouterLayer[] }).stack.find((l) => l.route?.path === "/:op")!.route!.stack.map((l) => l.handle);

/** The route's whole stack (guard, then handler), as the principal its auth gate would set for `user`. */
async function call(op: string, body: unknown, user: VerifiedUser | undefined, headers: Record<string, string> = {}) {
  mocks.verifiedUser.mockReturnValue(user);
  const status = vi.fn();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  status.mockReturnValue(res);
  json.mockReturnValue(res);
  // A header the caller chose: the route must not read the user from it.
  const req = { method: "POST", params: { op }, query: {}, headers: { "x-user-id": "victim", ...headers }, body } as unknown as Request;
  const principal: Principal | undefined = !user
    ? undefined
    : user.via === "run-token"
      ? { kind: "run", userId: user.userId, ids: [user.userId], orgId: user.orgId, sessionId: "s", agentSlug: undefined }
      : { kind: "user", userId: user.userId, ids: [user.userId], orgId: user.orgId };
  const stack = async () => {
    for (const handle of handles) {
      let next = false;
      await handle(req, res, () => {
        next = true;
      });
      if (!next) break;
    }
  };
  await (principal ? runAs(principal, stack) : stack());
  return { status: status.mock.calls[0]?.[0] ?? 200, body: json.mock.calls[0]?.[0] };
}

describe("devices router callers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deviceCall.mockResolvedValue({ ok: true });
  });

  it("relays every op for the user's browser session, as the verified user", async () => {
    const out = await call("list", { user: "victim", org: "other" }, { userId: "user-1", orgId: "org-1", via: "session" });
    expect(out.status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenCalledWith("list", { orgId: "org-1", userId: "user-1" }, {});
  });

  it("lets a Spaces delegation token revoke, and nothing else", async () => {
    const spaces: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "delegation" };
    expect((await call("revoke", { spacesRevoke: "signed" }, spaces)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenCalledWith("revoke", { orgId: "org-1", userId: "user-1" }, { spacesRevoke: "signed" });
    for (const op of ["list", "challenge", "delegate"]) {
      expect((await call(op, {}, spaces)).status, op).toBe(404);
    }
    expect(mocks.deviceCall).toHaveBeenCalledOnce();
  });

  it("refuses a run token, even for revoke", async () => {
    for (const via of ["run-token"] as const) {
      const out = await call("revoke", { spacesRevoke: "signed" }, { userId: "user-1", orgId: "org-1", via });
      expect(out, via).toEqual({ status: 403, body: { success: false, error: "Not allowed" } });
    }
    expect(mocks.deviceCall).not.toHaveBeenCalled();
  });

  it("refuses a person with no org", async () => {
    expect((await call("revoke", { spacesRevoke: "signed" }, { userId: "user-1", via: "session" })).status).toBe(404);
    expect(mocks.deviceCall).not.toHaveBeenCalled();
  });

  it("lets Spaces revoke for a person who has left their org, and does nothing else for them", async () => {
    const left = { userId: "user-1", via: "delegation" } as VerifiedUser;
    expect((await call("revoke", { spacesRevoke: "jws" }, left)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenCalledExactlyOnceWith("revoke", { orgId: "org-1", userId: "user-1" }, { spacesRevoke: "jws" });
    expect((await call("list", {}, left)).status).toBe(404);
    expect((await call("list", {}, { userId: "user-1", via: "session" } as VerifiedUser)).status).toBe(404);
    expect(mocks.deviceCall).toHaveBeenCalledOnce();
  });

  it("names only the caller's own user and org, never the body's, for whose device or delegation", async () => {
    const userB: VerifiedUser = { userId: "user-b", orgId: "org-1", via: "session" };
    const out = await call("revoke", { spacesRevoke: "signed", userId: "user-a", orgId: "org-2" }, userB);
    expect(out.status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenCalledWith("revoke", { orgId: "org-1", userId: "user-b" }, { spacesRevoke: "signed" });
  });

  it("refuses an agent of another org for agent grants (or none at all)", async () => {
    const userC: VerifiedUser = { userId: "user-c", orgId: "org-2", via: "session" };
    expect((await call("agent-grants", { agent: "agent-5" }, userC)).status).toBe(404);
    expect((await call("agent-grants", { agent: "agent-missing" }, { userId: "user-1", orgId: "org-1", via: "session" })).status).toBe(404);
    expect(mocks.deviceCall).not.toHaveBeenCalled();
  });

  it("relays what a passkey approved whole: an added or removed passkey, a reset, a delegation", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    const proof = { challenge: "Y2g", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
    const credential = { id: "aWQ", clientDataJSON: "Y2Q", attestationObject: "YXQ" };
    const delegation = { agent: "agent-9", job: "job-1", task: "ab".repeat(32), label: "Daily", until: 1800000000, later: "field" };
    const relayed: [string, Record<string, unknown>][] = [
      ["register", { challenge: "Y2g", credential, approval: proof }],
      ["register-confirm", { id: "enr_1", code: "012345" }],
      ["register-resend", { id: "enr_1" }],
      ["revoke", { passkeyId: "aWQ", ...proof }],
      ["revoke", { target: "device:dev_1", ...proof }],
      ["challenge", { purpose: "revoke", target: "device:dev_1" }],
      ["passkeys-reset", { target: "claw-user-2", ...proof }],
      ["delegate", { delegation, ...proof }],
      ["challenge", { purpose: "delegate", delegation }],
      ["challenge", { purpose: "share", share: { from: "creds/agent/claude", fromAgent: "agent-5", to: "creds/shared/sh-1" } }],
      ["challenge", { purpose: "add-passkey", passkey: "ab".repeat(32) }],
      ["challenge", { purpose: "passkeys-reset", target: "claw-user-2" }],
    ];
    for (const [op, body] of relayed) {
      expect((await call(op, { ...body, org: "other", user: "victim" }, user)).status, op).toBe(200);
      expect(mocks.deviceCall).toHaveBeenLastCalledWith(op, { orgId: "org-1", userId: "user-1" }, body);
      if (op !== "revoke") expect((await call(op, body, { ...user, via: "delegation" })).status, op).toBe(404);
    }
    for (const code of ["12345", "1234567", "abcdef"]) expect((await call("register-confirm", { id: "enr_1", code }, user)).status).toBe(400);
    for (const unproven of [{ all: true }, { deviceId: "dev_1" }, { target: "all" }]) expect((await call("revoke", unproven, user)).status).toBe(400);
    expect((await call("delegate", { deviceSignature: "sig" }, user)).status).toBe(400);
    expect((await call("passkeys-reset", { target: "claw-user-2" }, user)).status).toBe(400);
  });

  it("relays connection delegations: create (with a passkey) and list, for the session's user", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    const grant = { delegation: { server: "google", feature: "app-connectors", until: 1800000000 }, challenge: "Y2g", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
    expect((await call("delegate-connection", { ...grant, server: "evil" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("delegate-connection", { orgId: "org-1", userId: "user-1" }, grant);
    expect((await call("connection-delegations", {}, user)).status).toBe(200);
    expect((await call("delegate-connection", {}, user)).status).toBe(400);
  });

  it("relays org admins: the list and a passkey-approved change, for the session's user and org", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    expect((await call("admins", { org: "other" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("admins", { orgId: "org-1", userId: "user-1" }, {});
    const assertion = { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" };
    const change = { action: "org-admin-add", target: "claw-user-2", challenge: "Y2g", assertion };
    expect((await call("admins-change", { ...change, org: "other", user: "victim" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("admins-change", { orgId: "org-1", userId: "user-1" }, change);
    expect((await call("admins-change", { ...change, action: "org-admin-promote" }, user)).status).toBe(400);
    const list = { action: "org-admin-add-list", targets: ["claw-user-2", "claw-user-3"], challenge: "Y2g", assertion };
    expect((await call("admins-change", list, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("admins-change", { orgId: "org-1", userId: "user-1" }, list);
    expect((await call("admins-change", { ...list, targets: [] }, user)).status).toBe(400);
    expect((await call("admins-change", { ...list, action: "org-admin-remove" }, user)).status).toBe(400);
    const ask = { purpose: "org-admin", action: list.action, targets: list.targets };
    expect((await call("challenge", ask, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("challenge", { orgId: "org-1", userId: "user-1" }, ask);
    expect((await call("challenge", { purpose: "org-admin", action: "org-admin-add", target: "claw-user-2" }, user)).status).toBe(200);
    expect((await call("admins-change", change, { userId: "user-1", orgId: "org-1", via: "delegation" })).status).toBe(404);
  });

  it("relays the challenge for a connector's address, for the session's user and org", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    const ask = { purpose: "org-address", action: "mcp-connector-approve", target: "acme https://mcp.acme.example" };
    expect((await call("challenge", { ...ask, org: "other" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("challenge", { orgId: "org-1", userId: "user-1" }, ask);
  });

  it("relays the org's push list: the entries and a passkey-approved change, for the session's user and org", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    expect((await call("push-allowed", { org: "other" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("push-allowed", { orgId: "org-1", userId: "user-1" }, {});
    const assertion = { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" };
    const change = { action: "push-allow", target: "*@example.test", challenge: "Y2g", assertion };
    expect((await call("push-allowed-change", { ...change, org: "other", user: "victim" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("push-allowed-change", { orgId: "org-1", userId: "user-1" }, change);
    expect((await call("challenge", { purpose: "org-admin", action: "push-allow", target: "*@example.test" }, user)).status).toBe(200);
    for (const bad of [{ action: "push-everyone" }, { target: "" }, { target: `${"a".repeat(250)}@example.test` }, { assertion: undefined }]) {
      expect((await call("push-allowed-change", { ...change, ...bad }, user)).status).toBe(400);
    }
    expect((await call("push-allowed-change", change, { userId: "user-1", orgId: "org-1", via: "delegation" })).status).toBe(404);
  });

  it("relays the org's sandbox profiles: the list and a passkey-approved change, for the session's user and org", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    expect((await call("sandbox-repos", { org: "other" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("sandbox-repos", { orgId: "org-1", userId: "user-1" }, {});
    const assertion = { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" };
    const repos = Array.from({ length: 20 }, (_, i) => `github.com/acme/app-${i}`).sort();
    const target = ["app", "app-template", ...repos].join(" ");
    const auxRepos = repos.map((repo) => ({ name: repo, url: `https://${repo}.git`, defaultBranch: "main", workDir: "/w" }));
    mocks.appProfile.config = { slug: "app", name: "App", description: "", defaultBranch: "main", workDir: "/w", template: "app-template", steps: [], auxRepos };
    const change = { action: "sandbox-repo-add", target, challenge: "Y2g", assertion };
    expect((await call("challenge", { purpose: "org-admin", action: change.action, target }, user)).status).toBe(200);
    expect((await call("sandbox-repos-change", { ...change, org: "other", user: "victim" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("sandbox-repos-change", { orgId: "org-1", userId: "user-1" }, change);
    expect((await call("sandbox-repos-change", { ...change, action: "sandbox-repo-remove", target: "xyne-spaces" }, user)).status).toBe(200);
    for (const bad of [{ action: "push-allow" }, { target: "" }, { target: "a".repeat(8193) }, { assertion: undefined }]) {
      expect((await call("sandbox-repos-change", { ...change, ...bad }, user)).status).toBe(400);
    }
    // a profile is added as it is, checked before the passkey is asked for
    for (const [other, error] of [["xyne-spaces app-template github.com/acme/app", "profile-mismatch"], ["ap app-template github.com/acme/app", "unknown-profile"]] as const) {
      for (const [op, body] of [["challenge", { purpose: "org-admin", action: change.action, target: other }], ["sandbox-repos-change", { ...change, target: other }]] as const) {
        expect(await call(op, body, user)).toEqual({ status: 400, body: { success: false, error } });
      }
    }
    expect((await call("sandbox-repos-change", change, { userId: "user-1", orgId: "org-1", via: "delegation" })).status).toBe(404);
  });

  it("relays grants of others' credentials: the list, and a passkey-approved change, for the session's user and org", async () => {
    const user: VerifiedUser = { userId: "user-1", orgId: "org-1", via: "session" };
    expect((await call("agent-grants", { org: "other" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("agent-grants", { orgId: "org-1", userId: "user-1" }, {});
    const assertion = { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" };
    const grants = [{ server: "github", credential: "agent:agent-6" }];
    const change = { action: "agent-grant-add", agent: "agent-5", grants, challenge: "Y2g", assertion };
    expect((await call("agent-grants-change", { ...change, user: "victim" }, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("agent-grants-change", { orgId: "org-1", userId: "user-1" }, change);
    expect((await call("challenge", { purpose: "agent-grant", action: "agent-grant-add", agent: "agent-5", grants }, user)).status).toBe(200);
    const everyAgent = { ...change, agent: "*", grants: [{ server: "github", credential: "global" }] };
    expect((await call("agent-grants-change", everyAgent, user)).status).toBe(200);
    expect(mocks.deviceCall).toHaveBeenLastCalledWith("agent-grants-change", { orgId: "org-1", userId: "user-1" }, everyAgent);
    expect((await call("agent-grants-change", { ...change, grants: [] }, user)).status).toBe(400);
    expect((await call("agent-grants-change", { ...change, action: "agent-grant-all" }, user)).status).toBe(400);
    expect((await call("agent-grants-change", change, { userId: "user-1", orgId: "org-1", via: "delegation" })).status).toBe(404);
  });

  it("refuses a request that names no verified user, whatever its headers say", async () => {
    expect((await call("list", {}, undefined)).status).toBe(403);
    expect(mocks.deviceCall).not.toHaveBeenCalled();
  });
});

describe("devices router: binding the Claw user in Spaces before a register challenge", () => {
  const user: VerifiedUser = { userId: "claw-user-1", orgId: "org-1", via: "session" };
  const session = { "x-xyne-claw-session": "claw-session-1" };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deviceCall.mockResolvedValue({ challenge: "c" });
    mocks.bindClawUserInSpaces.mockResolvedValue(undefined);
  });

  it("binds the verified user's Claw id with their Claw session token, then asks for the challenge", async () => {
    const out = await call("challenge", { purpose: "register" }, user, session);
    expect(out.status).toBe(200);
    expect(mocks.bindClawUserInSpaces).toHaveBeenCalledWith("claw-session-1", "claw-user-1");
    expect(mocks.deviceCall).toHaveBeenCalledWith("challenge", { orgId: "org-1", userId: "claw-user-1" }, { purpose: "register" });
  });

  it("refuses when Spaces has the id bound to another person", async () => {
    mocks.bindClawUserInSpaces.mockRejectedValue(new SpacesAgentError("bound-to-another-person", 409));
    const out = await call("challenge", { purpose: "register" }, user, session);
    expect(out).toEqual({ status: 409, body: { success: false, error: "bound-to-another-person" } });
    expect(mocks.deviceCall).not.toHaveBeenCalled();
  });

  it("goes on when Spaces can't bind now (the vouch asks for the sign-in), and doesn't bind for approve", async () => {
    mocks.bindClawUserInSpaces.mockRejectedValue(new SpacesAgentError("sign-in-again", 403));
    expect((await call("challenge", { purpose: "register" }, user, session)).status).toBe(200);
    mocks.bindClawUserInSpaces.mockClear();
    expect((await call("challenge", { purpose: "approve", devicePublicKey: "AAAA" }, user, session)).status).toBe(200);
    expect(mocks.bindClawUserInSpaces).not.toHaveBeenCalled();
  });
});
