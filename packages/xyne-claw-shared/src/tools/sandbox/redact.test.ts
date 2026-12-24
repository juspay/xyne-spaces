import { expect, it } from "vitest";
import { redactSecrets } from "./redact.js";

// Made here, so no key-like text is in the source.
const body = "a1B2".repeat(12);
const pem = (end = true) => `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n${body}\n${end ? `-----END ${"PRIVATE"} KEY-----` : ""}`;

it.each([`KEY="${pem()}"`, `PRIVATE_KEY=${pem()}`, `PRIVATE_KEY="${pem().replaceAll("\n", "\\n")}"`, pem(false)])("a key goes whole, however it is written (%#)", (text) => {
  expect(redactSecrets(text)).not.toContain(body);
});

it("text after a key's first line alone is kept", () => {
  expect(redactSecrets(`a = '-----BEGIN ${"PRIVATE"} KEY-----'; keep_this()`)).toContain("keep_this()");
});
