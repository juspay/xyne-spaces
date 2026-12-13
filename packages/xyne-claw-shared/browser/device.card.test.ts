import { describe, expect, it } from "vitest";
import { canonicalJson, cardValuesHash } from "./device";

// (values as the browser sends them, their canonical JSON, its SHA-256). The same vectors as the
// data plane's tests/plane.rs CARD_VALUE_VECTORS: the browser signs this hash, the data plane
// derives it again (util::canonical_json) from the values claw-auth forwards.
const CARD_VALUE_VECTORS: Array<[string, string, string]> = [
  ["{}", "{}", "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"],
  ['{"b":1,"a":[2,{"d":3,"c":4}]}', '{"a":[2,{"c":4,"d":3}],"b":1}', "9da9574727f41f18e3a4ffeaa320b627d810e778f3685a63d22d8b3262962c6d"],
  [
    String.raw`{"answers":{"q2":["Beta","Alpha"],"q1":"Yes"},"notes":{"q1":"line\nbreak \"quoted\" \\ tab\t é ✓ \u0001"}}`,
    String.raw`{"answers":{"q1":"Yes","q2":["Beta","Alpha"]},"notes":{"q1":"line\nbreak \"quoted\" \\ tab\t é ✓ \u0001"}}`,
    "4c688d6182d0a6b1bce504c89f333b5c2a1d0905594f9f130b7a9961fe1125da",
  ],
  // Sorted by UTF-16 code units (JavaScript's sort): "😀" (D83D …) before "ｚ" (FF5A).
  ['{"ｚ":3,"😀":2,"é":1,"a":0,"B":null,"9":false,"10":true}', '{"10":true,"9":false,"B":null,"a":0,"é":1,"😀":2,"ｚ":3}', "aaa68aede611cb99d5d1c7906212588f02e827679c46653c82e99cd093eba6b8"],
  [
    '{"n":[1.5,-3,0,100000000000000000000,0.000001,9007199254740991],"t":true}',
    '{"n":[1.5,-3,0,100000000000000000000,0.000001,9007199254740991],"t":true}',
    "4c9f895ac3077d4dab6d7c7c5690398e0ed1af6ff2c113caac105d3e548a8018",
  ],
];

describe("cardValuesHash", () => {
  it.each(CARD_VALUE_VECTORS)("hashes %s as the data plane does", async (input, canonical, digest) => {
    const values = JSON.parse(input) as Record<string, unknown>;
    expect(canonicalJson(values)).toBe(canonical);
    expect(await cardValuesHash(values)).toBe(digest);
  });
});
