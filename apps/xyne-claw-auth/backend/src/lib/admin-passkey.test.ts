import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  user: { userId: "admin-1", orgId: "org-1", via: "session" } as { userId: string; orgId?: string; via: string } | undefined,
  calls: [] as Array<{ op: string; body: Record<string, unknown> }>,
  fail: null as null | { status: number; reason: string },
}));

vi.mock("../middleware/require-auth.js", () => ({ verifiedUser: () => state.user }));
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

const { adminPasskey, adminWriteTarget, requireAdminPasskey } = await import("./admin-passkey.js");

const proof = { challenge: "Y2hhbA", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
const req = (header?: string) => ({ headers: header === undefined ? {} : { "x-claw-admin-passkey": header } }) as unknown as Request;
const encoded = Buffer.from(JSON.stringify(proof)).toString("base64url");

beforeEach(() => {
  state.user = { userId: "admin-1", orgId: "org-1", via: "session" };
  state.calls = [];
  state.fail = null;
});

describe("requireAdminPasskey", () => {
  it("relays the passkey approval with the action and target the route names", async () => {
    await requireAdminPasskey(req(encoded), "mcp-connector-off", "grafana");
    expect(state.calls).toEqual([{ op: "admin-confirm", body: { ...proof, action: "mcp-connector-off", target: "grafana" } }]);
  });

  it("refuses without the header, or with one that isn't a passkey approval", async () => {
    await expect(requireAdminPasskey(req(), "mcp-connector-off", "grafana")).rejects.toMatchObject({ status: 403, message: "admin-passkey-required" });
    await expect(requireAdminPasskey(req("not-json"), "mcp-connector-off", "grafana")).rejects.toMatchObject({ status: 403 });
    expect(state.calls).toEqual([]);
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

describe("adminPasskey", () => {
  const write = (method: string, originalUrl: string, body?: string, header = encoded) =>
    ({ method, originalUrl, headers: { "x-claw-admin-passkey": header }, ...(body ? { rawBody: Buffer.from(body) } : {}) }) as unknown as Request;
  const run = async (r: Request) => {
    const next = vi.fn();
    await adminPasskey(r, {} as never, next);
    return next.mock.calls[0]?.[0] as unknown;
  };

  it("asks for the passkey over the method, the path after /api/v1 with its query, and the body", async () => {
    const body = JSON.stringify({ userId: "u-2", role: "CLAW_ADMIN" });
    expect(await run(write("POST", "/claw/api/v1/admin/roles?x=1", body))).toBeUndefined();
    expect(state.calls).toEqual([{ op: "admin-confirm", body: { ...proof, action: "POST", target: adminWriteTarget("/admin/roles?x=1", body) } }]);
  });

  it("names routes outside /admin the same way", async () => {
    await run(write("POST", "/claw/api/v1/agents/ops-bot/promote"));
    expect(state.calls[0]?.body.target).toBe(adminWriteTarget("/agents/ops-bot/promote", ""));
  });

  it("refuses without the passkey", async () => {
    expect(await run(write("DELETE", "/claw/api/v1/admin/roles/u-2", undefined, ""))).toMatchObject({ status: 403, message: "admin-passkey-required" });
  });
});
