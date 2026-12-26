import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { findSecretKinds, redactSecrets } from "./redact.js";

// Made here, so no key-like text is in the source.
const body = "a1B2".repeat(12);
const pem = (end = true) => `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n${body}\n${end ? `-----END ${"PRIVATE"} KEY-----` : ""}`;

it.each([`KEY="${pem()}"`, `PRIVATE_KEY=${pem()}`, `PRIVATE_KEY="${pem().replaceAll("\n", "\\n")}"`, pem(false)])("a key goes whole, however it is written (%#)", (text) => {
  expect(redactSecrets(text)).not.toContain(body);
});

it("text after a key's first line alone is kept", () => {
  expect(redactSecrets(`a = '-----BEGIN ${"PRIVATE"} KEY-----'; keep_this()`)).toContain("keep_this()");
});

describe("JSON Web Tokens", () => {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  // Hex, so no part can look like another kind of key ("sk-…"), which an earlier rule would mask.
  const hex = (bytes: number) => randomBytes(bytes).toString("hex");
  const tokens = [
    ["HS256", 32, {}],
    ["ES256", 64, { kid: randomUUID() }],
    ["RS256", 256, { kid: "a-b_c", x5c: [hex(900)] }],
    ["EdDSA", 64, { typ: "at+jwt" }],
  ].flatMap(([alg, bytes, header]) =>
    Array.from({ length: 25 }, () =>
      [part({ alg, typ: "JWT", ...(header as object) }), part({ sub: randomUUID(), iat: 1, scope: hex(30) }), `${hex((bytes as number) / 4)}-_${hex((bytes as number) / 4)}`].join("."),
    ),
  );

  it.each([
    ["alone", "", ""],
    ["in a header", "Authorization: Bearer ", "\n"],
    ["in JSON", '{"id_token":"', '"}'],
    ["in a URL", "https://x.example/cb?id_token=", "&state=1"],
    ["after a name and a dash", "see session-", " now"],
    ["after another run of its characters", "a-b.c_d ", "."],
  ])("leaves none of a token %s", (_name, before, after) => {
    for (const token of tokens) {
      const out = redactSecrets(before + token + after);
      for (const piece of token.split(".")) expect(out).not.toContain(piece.replace(/-+$/, ""));
      expect(findSecretKinds(before + token + after)).toContain("JWT");
    }
  });

  it("keeps what stands before it, and masks each of several", () => {
    expect(redactSecrets(`see session-${tokens[0]} and ${tokens[1]}`)).toBe("see session-[REDACTED_JWT] and [REDACTED_JWT]");
  });
});
