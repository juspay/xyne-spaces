import { describe, expect, it } from "vitest";
import { argsHash, canonicalJson, sha256Hex } from "./device";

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
