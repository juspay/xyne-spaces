import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { adminWriteTarget, argsHash, isAdminPasskeyRequired, canonicalJson, sha256Hex } from "./device";
import { aesOpen, aesSeal, openingKey, sealingKey } from "./sealed-box";
import { enc } from "./util";

// The same vectors as the data plane's and claw-auth's tests: the browser signs argsHash, the
// data plane hashes the argsJson bytes claw-auth sends, so they must agree byte for byte.
describe("argsHash", () => {
  it("hashes the canonical JSON (sorted keys, arrays in order, no whitespace)", async () => {
    const params = { b: 1, a: [2, { d: 3, c: 4 }] };
    const canonical = '{"a":[2,{"c":4,"d":3}],"b":1}';
    expect(canonicalJson(params)).toBe(canonical);
    expect(await argsHash(params)).toBe(await sha256Hex(canonical));
  });

  it("is the same for the same arguments in any key order", async () => {
    expect(await argsHash({ x: "1", y: { q: true, p: null } })).toBe(await argsHash({ y: { p: null, q: true }, x: "1" }));
  });

  it("hashes missing arguments as an empty object", async () => {
    expect(await argsHash(undefined)).toBe(await sha256Hex("{}"));
  });

  it("matches a known SHA-256", async () => {
    expect(await sha256Hex("{}")).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });
});

describe("sealed box", () => {
  const dec = new TextDecoder();

  it("round-trips, and is bound to its info and AAD", async () => {
    // A recipient key made for this test only.
    const recipient = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
    const { epk, key } = await sealingKey(point, "claw-test/v1");
    const box = await aesSeal(key, "claw-test/v1|a", enc.encode("sealed-box"));
    const open = async (info: string, aad: string) => dec.decode(await aesOpen(await openingKey(recipient.privateKey, point, epk, info), aad, box));
    expect(await open("claw-test/v1", "claw-test/v1|a")).toBe("sealed-box");
    await expect(open("claw-other/v1", "claw-test/v1|a")).rejects.toThrow();
    await expect(open("claw-test/v1", "claw-test/v1|b")).rejects.toThrow();
  });
});

describe("adminWriteTarget", () => {
  // claw-auth computes the same (lib/admin-passkey.ts adminWriteTarget): path after /api/v1, query, body hash.
  const hash = (body: string) => createHash("sha256").update(body).digest("hex");

  it("names the path after /api/v1 with its query, and the body's hash, whatever prefix the URL has", async () => {
    const body = JSON.stringify({ userId: "u-2" });
    expect(await adminWriteTarget("https://spaces.example/claw/api/v1/admin/roles?role=CLAW_ADMIN", body)).toBe(`/admin/roles?role=CLAW_ADMIN#${hash(body)}`);
    expect(await adminWriteTarget("/api/v1/agents/ops-bot/promote")).toBe(`/agents/ops-bot/promote#${hash("")}`);
  });

  it("is undefined outside /api/v1", async () => {
    expect(await adminWriteTarget("/api/auth/validate", "{}")).toBeUndefined();
  });
});

describe("isAdminPasskeyRequired", () => {
  const refusal = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("matches only claw-auth's 403 admin-passkey-required", () => {
    expect(isAdminPasskeyRequired(refusal(403, "admin-passkey-required"))).toBe(true);
    expect(isAdminPasskeyRequired(refusal(403, "not-admin"))).toBe(false);
    expect(isAdminPasskeyRequired(refusal(400, "admin-passkey-required"))).toBe(false);
    expect(isAdminPasskeyRequired("admin-passkey-required")).toBe(false);
  });
});
