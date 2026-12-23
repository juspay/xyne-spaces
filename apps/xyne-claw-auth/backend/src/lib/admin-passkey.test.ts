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

const { orgTokensPasskeyOf, requireAdminPasskey } = await import("./admin-passkey.js");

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

describe("orgTokensPasskeyOf", () => {
  const listReq = (headers: Record<string, string>) => ({ headers }) as unknown as Request;

  it("reads the passkey for the org's git token list from its own header, beside another action's, and checks nothing itself", () => {
    expect(orgTokensPasskeyOf(listReq({ "x-claw-org-tokens-passkey": encoded, "x-claw-admin-passkey": "not-json" }))).toEqual(proof);
    // the action's header is not the list's
    expect(orgTokensPasskeyOf(listReq({ "x-claw-admin-passkey": encoded }))).toBeNull();
    expect(state.calls).toEqual([]);
  });

  it("refuses one that isn't a passkey approval, or one from anything but the admin's own browser session", () => {
    for (const bad of ["not-json", "", Buffer.from(JSON.stringify({ challenge: "Y2hhbA" })).toString("base64url")]) {
      expect(() => orgTokensPasskeyOf(listReq({ "x-claw-org-tokens-passkey": bad })), bad).toThrow(expect.objectContaining({ status: 403, message: "admin-passkey-required" }));
    }
    state.user = { userId: "admin-1", via: "delegation" };
    expect(() => orgTokensPasskeyOf(listReq({ "x-claw-org-tokens-passkey": encoded }))).toThrow(expect.objectContaining({ status: 403, message: "browser-session-required" }));
  });
});
