import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, sha256Hex } from "./canonical-json.js";

describe("canonicalJson", () => {
  it("sorts object keys recursively and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it("writes values as JSON.stringify does", () => {
    expect(canonicalJson({ s: "é\n\"", n: 1.5, t: true, z: null, u: undefined })).toBe('{"n":1.5,"s":"é\\n\\"","t":true,"z":null}');
    expect(canonicalJson([])).toBe("[]");
    expect(canonicalJson({})).toBe("{}");
  });

  it("sorts keys by UTF-16 code units (JS default sort)", () => {
    expect(canonicalJson({ b: 1, B: 2, _: 3, "10": 4, "9": 5 })).toBe('{"10":4,"9":5,"B":2,"_":3,"b":1}');
  });
});

describe("sha256Hex", () => {
  it("hashes the UTF-8 bytes of the text", async () => {
    const text = canonicalJson({ title: "Fix ✓", body: "x" });
    expect(await sha256Hex(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
