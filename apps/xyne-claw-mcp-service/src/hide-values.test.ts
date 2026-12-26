import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hideValues } from "./hide-values.js";

describe("hideValues", () => {
  it("hides a value in each form a request carries it, nested ones too", () => {
    const value = 'va/lue+ "one"~?>\n(2)';
    const hide = hideValues({ token: ` ${value} `, more: { key: "nested-value" } });
    const base64 = Buffer.from(value).toString("base64");
    const percent = [encodeURIComponent(value), encodeURI(value), new URLSearchParams({ v: value }).toString().slice(2)];
    const lowerCase = percent.map((form) => form.replace(/%../g, (hex) => hex.toLowerCase()));
    for (const form of [value, base64, base64.replace(/=+$/, ""), Buffer.from(value).toString("base64url"), ...percent, ...lowerCase, JSON.stringify(value).slice(1, -1), "nested-value"]) {
      expect(hide(`before ${form} after`), form).toBe("before [hidden] after");
    }
  });

  it("hides the longer of two values whole, and leaves other text alone", () => {
    const hide = hideValues({ a: "part", b: "part-and-more", c: "on", d: "", e: 7 });
    expect(hide("part-and-more, part, on 7")).toBe("[hidden], [hidden], on 7");
  });

  it("hides the secrets of a JSON value, and each line of a longer one", () => {
    const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const hide = hideValues({ keyFile: JSON.stringify({ type: "service_account", private_key: pem, client_email: "svc@example-project.example.com", token_uri: "https://oauth.example.com/token", universe_domain: "googleapis.example", project_id: "example-project-0001", ssl: "true", port: "8123", more: { client_secret: "short-1", api_key: "true", password: "admin", note: "0123456789abcdef-note" } }, null, 2) });
    const lines = pem.trim().split("\n");
    expect(hide(pem.trim())).toBe("[hidden]");
    expect(hide(JSON.stringify(pem))).not.toContain(lines[1]);
    for (const part of [...lines, "short-1", "0123456789abcdef-note"]) expect(hide(`before ${part} after`), part).toBe("before [hidden] after");
    const plain = "service_account svc@example-project.example.com https://oauth.example.com/token googleapis.example example-project-0001 is_true 81234 administrator";
    expect(hide(plain)).toBe(plain);
  });

  it("hides the sign-in and the secrets of a URL or connection string, and not its other words", () => {
    const password = "p@ss/word-1";
    const encoded = encodeURIComponent(password);
    for (const connection of [
      `mongodb://reader:${encoded}@a.example.net:27017,b.example.net:27017/db?authSource=admin`,
      `mongodb://reader:${password}@a.example.net:27017,b.example.net:27017/db?authSource=admin`,
    ]) {
      const hide = hideValues({ connection });
      const hidden = connection.includes(encoded) ? [encoded, password] : [password];
      for (const part of [...hidden, `reader:${hidden[0]}`, Buffer.from(`reader:${password}`).toString("base64")]) expect(hide(`before ${part} after`), part).toBe("before [hidden] after");
      expect(hide("reader is not authorized on admin, b.example.net:27017")).toBe("reader is not authorized on admin, b.example.net:27017");
    }
    const hide = hideValues({ url: "https://tools.example.net/s/0123456789abcdef0123/mcp?api_key=short-1&region=eu-west" });
    expect(hide("0123456789abcdef0123, short-1, eu-west, /mcp, tools.example.net")).toBe("[hidden], [hidden], eu-west, /mcp, tools.example.net");
  });

  it("hides two fields joined for a Basic header", () => {
    const hide = hideValues({ baseUrl: "https://ci.example.net", username: "me", token: "value-1" });
    for (const encoding of ["base64", "base64url"] as const) expect(hide(`Basic ${Buffer.from("me:value-1").toString(encoding)}`)).toBe("Basic [hidden]");
  });

  it("takes values it can't parse", () => {
    const hide = hideValues({ a: "{not json", b: "https://%zz:%zz@x", c: "://", d: "https://", e: "[1, null, true]" });
    expect(hide("plain text")).toBe("plain text");
  });
});
