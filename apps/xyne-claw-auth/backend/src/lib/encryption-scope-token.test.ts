import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";

const claw = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

const cfg = vi.hoisted(() => ({ clawEncryptionUrl: "http://xyne-claw-encryption:3010" }));
vi.mock("../config.js", () => ({
  CONFIG: {
    get clawEncryptionUrl() {
      return cfg.clawEncryptionUrl;
    },
    clawServicePrivateKey: claw.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    clawServiceKeyId: "claw-1",
    spacesDelegationPublicKeys: {},
    clawRuntimePublicKeys: {},
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));

const { encryptionTransferToken, mintEncryptionScopeToken, runEncryptionScopeToken, runScopeOwner } = await import("./encryption-scope-token.js");

function decode(token: string) {
  const [h, p, s] = token.split(".");
  const signed = verify("sha256", Buffer.from(`${h}.${p}`), { key: claw.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url"));
  return {
    signed,
    header: JSON.parse(Buffer.from(h!, "base64url").toString()) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(p!, "base64url").toString()) as Record<string, unknown>,
  };
}

describe("mintEncryptionScopeToken", () => {
  it("signs the run's scope for xyne-claw-encryption with claw-auth's service key", () => {
    const { signed, header, payload } = decode(
      mintEncryptionScopeToken({ sessionId: "run-1", orgId: "org-a", userId: "u1", agentId: "a1", conversationId: "c1", ops: ["decrypt", "encrypt", "decrypt"] }),
    );
    expect(signed).toBe(true);
    expect(header).toEqual({ alg: "ES256", typ: "xyne-claw-scope+jwt", kid: "claw-1" });
    expect(payload).toMatchObject({ iss: "xyne-claw-auth", aud: "xyne-claw-encryption", sid: "run-1", org: "org-a", sub: "u1", agt: "a1", conv: "c1", ops: ["decrypt", "encrypt"] });
    expect((payload["exp"] as number) - (payload["iat"] as number)).toBe(2 * 60 * 60);
  });

  it("leaves out agent and conversation when the scope has none, and caps the lifetime", () => {
    const { payload } = decode(mintEncryptionScopeToken({ sessionId: "s", orgId: "o", userId: "u", ops: ["encrypt"], ttlSeconds: 7 * 24 * 3600 }));
    expect(payload).not.toHaveProperty("agt");
    expect(payload).not.toHaveProperty("conv");
    expect((payload["exp"] as number) - (payload["iat"] as number)).toBe(12 * 60 * 60);
  });

  it("refuses an incomplete scope", () => {
    expect(() => mintEncryptionScopeToken({ sessionId: "", orgId: "o", userId: "u", ops: ["encrypt"] })).toThrow();
    expect(() => mintEncryptionScopeToken({ sessionId: "s", orgId: "o", userId: "u", ops: [] })).toThrow();
  });
});

describe("runEncryptionScopeToken", () => {
  const run = { sessionId: "run-1", orgId: "org-a", userId: "u1", agentId: "a1", conversationId: "c1", ttlSeconds: 6 * 3600 };

  it("gives a run encrypt and decrypt on its own scope", () => {
    const { payload } = decode(runEncryptionScopeToken(run)!);
    expect(payload).toMatchObject({ sid: "run-1", org: "org-a", sub: "u1", agt: "a1", conv: "c1", ops: ["encrypt", "decrypt"] });
  });

  it("issues nothing when the encryption service isn't configured", () => {
    cfg.clawEncryptionUrl = "";
    try {
      expect(runEncryptionScopeToken(run)).toBeUndefined();
    } finally {
      cfg.clawEncryptionUrl = "http://xyne-claw-encryption:3010";
    }
  });
});

describe("encryptionTransferToken", () => {
  it("authorises one re-seal from one conversation to another of the same user and agent, briefly", () => {
    const { signed, header, payload } = decode(encryptionTransferToken("org-a", { userId: "u1", agentId: "a1" }, "c1", "c2")!);
    expect(signed).toBe(true);
    expect(header).toEqual({ alg: "ES256", typ: "xyne-claw-transfer+jwt", kid: "claw-1" });
    expect(payload).toMatchObject({
      iss: "xyne-claw-auth",
      aud: "xyne-claw-encryption",
      ops: ["reseal"],
      org: "org-a",
      from: { sub: "u1", agt: "a1", conv: "c1" },
      to: { sub: "u1", agt: "a1", conv: "c2" },
    });
    expect((payload["exp"] as number) - (payload["iat"] as number)).toBe(600);
  });

  it("issues nothing when the encryption service isn't configured", () => {
    cfg.clawEncryptionUrl = "";
    try {
      expect(encryptionTransferToken("o", { userId: "a", agentId: "g" }, "c1", "c2")).toBeUndefined();
    } finally {
      cfg.clawEncryptionUrl = "http://xyne-claw-encryption:3010";
    }
  });
});

describe("runScopeOwner", () => {
  // GET /agent-chat/:slug/task-intake answers { org, user, agent } from this owner, and a browser
  // binds a sealed task to them with the conversation: they are the run token's own claims.
  it("names the owner a run's token carries: the agent's org, the user, the agent's id, the conversation", () => {
    const owner = runScopeOwner({ id: "agent-uuid", orgId: "agent-org" }, "claw-user", "chat-1");
    expect(owner).toEqual({ orgId: "agent-org", userId: "claw-user", agentId: "agent-uuid", conversationId: "chat-1" });
    const { payload } = decode(runEncryptionScopeToken({ sessionId: "run-1", ...owner })!);
    expect({ org: payload["org"], user: payload["sub"], agent: payload["agt"], conversation: payload["conv"] }).toEqual({
      org: owner.orgId,
      user: owner.userId,
      agent: owner.agentId,
      conversation: "chat-1",
    });
  });

  it("names no conversation when the run has none", () => {
    const owner = runScopeOwner({ id: "agent-uuid", orgId: "agent-org" }, "claw-user");
    expect(owner).toEqual({ orgId: "agent-org", userId: "claw-user", agentId: "agent-uuid" });
    expect(decode(runEncryptionScopeToken({ sessionId: "run-1", ...owner })!).payload).not.toHaveProperty("conv");
  });
});
