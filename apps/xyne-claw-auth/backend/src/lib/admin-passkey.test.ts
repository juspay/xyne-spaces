import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  user: { userId: "admin-1", orgId: "org-1", via: "session" } as { userId: string; orgId?: string; via: string } | undefined,
  calls: [] as Array<{ op: string; body: Record<string, unknown> }>,
  fail: null as null | { status: number; reason: string },
}));

vi.mock("../middleware/require-auth.js", () => ({ verifiedUser: () => state.user }));
const findMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { user: { findMany } } }));
vi.mock("./data-plane.js", () => {
  class DataPlaneError extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  }
  return {
    DataPlaneError,
    deviceCall: vi.fn(async (op: string, _user: unknown, body: Record<string, unknown>) => {
      state.calls.push({ op, body });
      if (state.fail) throw new DataPlaneError(state.fail.status, "refused", state.fail.reason);
      return { ok: true };
    }),
  };
});

const { requireAdminPasskey } = await import("./admin-passkey.js");

const proof = { challenge: "Y2hhbA", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
const req = (header?: string) => ({ headers: header === undefined ? {} : { "x-claw-admin-passkey": header } }) as unknown as Request;
const encoded = Buffer.from(JSON.stringify(proof)).toString("base64url");

beforeEach(() => {
  state.user = { userId: "admin-1", orgId: "org-1", via: "session" };
  state.calls = [];
  state.fail = null;
  findMany.mockResolvedValue([]);
});

describe("requireAdminPasskey", () => {
  it("relays the passkey approval with the action and target the route names", async () => {
    await requireAdminPasskey(req(encoded), "mcp-connector-off", "grafana");
    expect(state.calls).toEqual([{ op: "admin-confirm", body: { ...proof, action: "mcp-connector-off", target: "grafana" } }]);
  });

  it("says when it is an agent admin's action, which the org's admin list isn't asked about", async () => {
    await requireAdminPasskey(req(encoded), "agent-promote", "helper", "agent-admin");
    expect(state.calls).toEqual([{ op: "admin-confirm", body: { ...proof, action: "agent-promote", target: "helper", role: "agent-admin" } }]);
  });

  it("refuses without the header, or with one that isn't a passkey approval", async () => {
    await expect(requireAdminPasskey(req(), "mcp-connector-off", "grafana")).rejects.toMatchObject({ status: 403, message: "admin-passkey-required" });
    await expect(requireAdminPasskey(req("not-json"), "mcp-connector-off", "grafana")).rejects.toMatchObject({ status: 403 });
    expect(state.calls).toEqual([]);
  });

  it("answers what to approve, with the names of the caller's org for the ids in it", async () => {
    findMany.mockResolvedValue([{ id: "user-2", name: "Two", email: "two@example.com" }]);
    await expect(requireAdminPasskey(req(), "org-member-role", "user-2 OWNER")).rejects.toMatchObject({
      status: 403,
      extra: { action: "org-member-role", target: "user-2 OWNER", role: "org-admin", names: { "user-2": "Two (two@example.com)" } },
    });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { orgId: "org-1", id: { in: ["user-2", "OWNER"] } } }));
  });

  it("refuses a caller that isn't the admin's own browser session", async () => {
    state.user = { userId: "admin-1", via: "delegation" };
    await expect(requireAdminPasskey(req(encoded), "mcp-connector-off", "grafana")).rejects.toMatchObject({ status: 403, message: "browser-session-required" });
  });

  it("passes on the data plane's refusal as a 403", async () => {
    state.fail = { status: 403, reason: "challenge-wrong-action" };
    await expect(requireAdminPasskey(req(encoded), "mcp-connector-revoke", "grafana")).rejects.toMatchObject({ status: 403, message: "challenge-wrong-action" });
  });
});
