import { beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => ({ obtain: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { user: { findUnique: async () => ({ orgId: "org-1" }) } } }));
vi.mock("./data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./data-plane.js")>()),
  connectionActor: async (userId: string) => ({ orgId: "org-1", userId }),
  credentialIntakeKey: async () => ({ keyId: "intake-1", publicKey: "point" }),
  obtainConnectorCredential: plane.obtain,
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
const definitions = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("../mcp/connector-definitions.js", () => ({ resolveConnectorDefinition: definitions.resolve }));

const { DataPlaneError } = await import("./data-plane.js");
const { connectorBox, connectorIntake, sealTypedConnector } = await import("./connector-credentials.js");

const box = { keyId: "intake-1", epk: "e", sealed: "s", deviceSignature: "sig" };
const save = (over: Partial<Parameters<typeof sealTypedConnector>[0]> = {}) =>
  sealTypedConnector({ actorUserId: "u1", ref: { kind: "user", userId: "u1", mcpServerId: "srv" }, server: { type: "asana", name: "Asana" }, box, ...over });

beforeEach(() => {
  plane.obtain.mockReset().mockResolvedValue("ct");
  definitions.resolve.mockReset().mockResolvedValue({ credentialFields: [{ name: "token" }, { name: "site", optional: true }], healthCheck: { name: "whoami", params: {} } });
});

describe("connector credentials", () => {
  it("relays the box to be tried and sealed, and returns only ciphertext columns", async () => {
    expect(await save()).toEqual({ encryptedCreds: "ct", iv: null, authTag: null });
    expect(plane.obtain).toHaveBeenCalledWith(
      { orgId: "org-1", userId: "u1" },
      { org: "org-1", user: "u1", path: "creds/mcp/user/srv" },
      { serverType: "asana", httpTemplate: undefined, box, required: ["token"], check: { name: "whoami", params: {} } },
    );
  });

  it("saves nothing when the check fails, and says why", async () => {
    plane.obtain.mockRejectedValue(new DataPlaneError(422, "x", "invalid token"));
    await expect(save()).rejects.toMatchObject({ status: 400, message: "Couldn't connect Asana: invalid token. Nothing was saved." });
  });

  it("refuses readable credentials and a malformed box", () => {
    expect(() => connectorBox({ credentials: { token: "typed" } })).toThrow(/update the app/);
    expect(() => connectorBox({ box: { keyId: "k" } })).toThrow(/box must be/);
    expect(connectorBox({ credentials: {} })).toBeUndefined();
    expect(connectorBox({ box })).toEqual(box);
  });

  it("needs a signed box also when there is nothing to type, and checks nothing then", async () => {
    await expect(save({ box: undefined })).rejects.toMatchObject({ status: 400 });
    definitions.resolve.mockResolvedValue({ credentialFields: [], healthCheck: { name: "x", params: {} } });
    await expect(save({ box: undefined })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Xyne Spaces in your browser/) });
    expect(plane.obtain).not.toHaveBeenCalled();
    await save();
    expect(plane.obtain.mock.calls[0]![2]).toMatchObject({ required: [], check: undefined });
  });

  it("never stores a connection to Spaces, which every run already has", async () => {
    await expect(save({ server: { type: "xyne-spaces", name: "Xyne Spaces" } })).rejects.toMatchObject({ status: 400 });
    expect(plane.obtain).not.toHaveBeenCalled();
  });

  it("passes on a refusal's reason, and hides a failure's", async () => {
    plane.obtain.mockRejectedValue(new DataPlaneError(403, "x", "no-passkey"));
    await expect(save()).rejects.toMatchObject({ status: 403, message: "no-passkey" });
    plane.obtain.mockRejectedValue(new DataPlaneError(503, "internal detail"));
    await expect(save()).rejects.toMatchObject({ status: 502, message: "Credentials can't be saved right now. Try again." });
  });

  it("tells the browser what to seal for", async () => {
    expect(await connectorIntake({ kind: "global", orgId: "org-1", mcpServerId: "srv" }, "asana")).toEqual({
      keyId: "intake-1", publicKey: "point", org: "org-1", user: "org", path: "creds/mcp/global/srv", kind: "mcp:asana",
    });
  });
});
