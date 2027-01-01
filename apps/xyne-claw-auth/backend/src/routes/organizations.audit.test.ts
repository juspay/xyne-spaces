import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const mocks = vi.hoisted(() => ({ audit: vi.fn(), member: vi.fn(), passkey: vi.fn(), upsert: vi.fn(), admins: new Set<string>() }));

vi.mock("../lib/audit.js", () => ({ writeAuditLog: mocks.audit }));
vi.mock("../db.js", () => ({
  prisma: {
    orgMember: { findUnique: mocks.member, count: async () => 2, upsert: mocks.upsert, update: async () => ({}) },
    user: { update: async () => ({}) },
  },
}));
vi.mock("../middleware/agent-acl.js", () => ({
  forgetOrgAdmins: vi.fn(), getRequesterId: () => "admin-1", isOrgAdmin: async () => true, isOrgOwner: async () => true, orgAdmins: async () => mocks.admins,
}));
vi.mock("../lib/admin-passkey.js", async (importOriginal) => ({ ...(await importOriginal<object>()), requireAdminPasskey: mocks.passkey }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/users-jit.js", () => ({
  resolveCanonicalUserIdOrSelf: async (id: string) => id,
  findUserByAnyId: async (id: string) => ({ id, orgId: "org-1", email: "someone@example.test" }),
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));

import { HttpError } from "../lib/http.js";
import { organizationsRouter } from "./organizations.js";

type Handler = (req: Request, res: Response, next: (err?: unknown) => void) => unknown;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

function call(method: string, path: string, body: unknown = {}, query: Record<string, string> = {}): Promise<unknown> {
  const handler = (organizationsRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!.stack.at(-1)!.handle;
  return new Promise((resolve) => {
    const res = { status() { return this; }, json: resolve };
    handler({ params: { id: "org-1", userId: "user-2" }, body, query, headers: {} } as unknown as Request, res as unknown as Response, resolve);
  });
}

const MEMBER = "/:id/members/:userId";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admins = new Set();
  mocks.passkey.mockResolvedValue(undefined);
  mocks.upsert.mockResolvedValue({});
  mocks.member.mockResolvedValue({ role: "MEMBER", leftAt: null, agentAdmin: false });
});

describe("org membership audit rows", () => {
  it.each([
    ["added", "ROLE_GRANTED", "role MEMBER", { role: "MEMBER" }, () => {
      mocks.member.mockResolvedValue(null);
      return call("post", "/:id/members", { userIdOrEmail: "user-2" });
    }],
    ["role", "ROLE_GRANTED", "from MEMBER, to ADMIN", { from: "MEMBER", to: "ADMIN" }, () => {
      mocks.admins.add("user-2");
      return call("patch", MEMBER, { role: "ADMIN" });
    }],
    ["role", "ROLE_REVOKED", "from OWNER, to ADMIN", { from: "OWNER", to: "ADMIN" }, () => {
      mocks.member.mockResolvedValue({ role: "OWNER", leftAt: null });
      return call("patch", MEMBER, { role: "ADMIN" });
    }],
    ["agent-admin", "ROLE_GRANTED", "agentAdmin true", { agentAdmin: true }, () => call("put", `${MEMBER}/agent-admin`, { agentAdmin: true })],
    ["removed", "ROLE_REVOKED", "role MEMBER", { role: "MEMBER" }, () => call("delete", MEMBER)],
  ])("%s writes one %s row with ids and roles only", async (change, eventType, note, detail, act) => {
    await act();
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledWith({
      orgId: "org-1", actorUserId: "admin-1", eventType, targetId: "user-2", description: `Org member user-2: ${change} (${note})`, metadata: { kind: "orgMember", change, ...detail },
    });
  });

  it("writes none for a check, an unchanged role or a refused change", async () => {
    await call("delete", MEMBER, {}, { check: "1" });
    await call("patch", MEMBER, { role: "MEMBER" });
    await call("put", `${MEMBER}/agent-admin`, { agentAdmin: false });
    await call("patch", MEMBER, { role: "ADMIN" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("writes none when the passkey is refused", async () => {
    mocks.passkey.mockRejectedValue(new HttpError(403, "admin-passkey-required"));
    await call("patch", MEMBER, { role: "MEMBER" });
    await call("put", `${MEMBER}/agent-admin`, { agentAdmin: true });
    await call("delete", MEMBER);
    mocks.member.mockResolvedValue({ role: "ADMIN", leftAt: null });
    mocks.admins.add("user-2");
    await call("patch", MEMBER, { role: "OWNER" });
    mocks.admins.clear();
    mocks.member.mockResolvedValue(null);
    await call("post", "/:id/members", { userIdOrEmail: "user-2" });
    await call("post", "/:id/members/list", { people: ["user-2", "user-3"] });
    expect(mocks.passkey).toHaveBeenCalledTimes(5);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("writes one row per person of a list, only for those who were added", async () => {
    mocks.member.mockResolvedValue(null);
    mocks.upsert.mockImplementation(async ({ create }: { create: { userId: string } }) => {
      if (create.userId === "user-3") throw new Error("no");
      return {};
    });
    await call("post", "/:id/members/list", { people: ["user-2", "user-3", "user-4"] });
    expect(mocks.passkey).toHaveBeenCalledOnce();
    expect(mocks.audit.mock.calls.map(([row]) => row)).toEqual(["user-2", "user-4"].map((id) => ({
      orgId: "org-1", actorUserId: "admin-1", eventType: "ROLE_GRANTED", targetId: id, description: `Org member ${id}: added (role MEMBER)`, metadata: { kind: "orgMember", change: "added", role: "MEMBER" },
    })));
  });
});
