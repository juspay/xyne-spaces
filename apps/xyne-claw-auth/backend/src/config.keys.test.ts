import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const root = vi.hoisted(() => {
  const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
  process.env["ENCRYPTION_KEY"] = Buffer.from(key).toString("hex");
  return key;
});
vi.mock("./db.js", () => ({ prisma: {} }));

const { CONFIG } = await import("./config.js");
const { decrypt, encrypt } = await import("./crypto.js");
const { canonicalActionPayload, signAction, verifyActionSignature } = await import("./routes/mcp.js");

describe("the keys derived from ENCRYPTION_KEY", () => {
  it("open stored text sealed with the data key only", () => {
    const own = encrypt("text", CONFIG.encryptionKey);
    expect(decrypt(own.ciphertext, own.iv, own.authTag, CONFIG.encryptionKey)).toBe("text");
    for (const key of [Buffer.from(root), randomBytes(32)]) {
      const other = encrypt("text", key);
      expect(() => decrypt(other.ciphertext, other.iv, other.authTag, CONFIG.encryptionKey)).toThrow();
    }
  });

  it("verify an action signed with the action key only", () => {
    const action = { serverType: "github", tool: "create_issue", params: { title: "t" }, userId: "u1" };
    expect(verifyActionSignature(action, signAction(action))).toBe(true);
    const underRoot = createHmac("sha256", Buffer.from(root)).update(canonicalActionPayload(action)).digest("hex");
    expect(verifyActionSignature(action, underRoot)).toBe(false);
  });
});
