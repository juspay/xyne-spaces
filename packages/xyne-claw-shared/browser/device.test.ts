import { describe, expect, it } from "vitest";
import { argsHash, canonicalJson, sha256Hex } from "./device";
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
