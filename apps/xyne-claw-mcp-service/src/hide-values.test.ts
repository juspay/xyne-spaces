import { generateKeyPairSync, randomUUID } from "node:crypto";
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

  it("hides the secret in a header's value, a setting, a list and a sign-in without a password", () => {
    const token = `t${randomUUID().replaceAll("-", "")}`;
    const basic = Buffer.from(`me:${token}`).toString("base64");
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ auth: `Bearer ${token}` }, token],
      [{ auth: `Basic ${basic}` }, basic],
      [{ auth: `Basic ${basic}` }, token],
      [{ token }, Buffer.from(`${token}:`).toString("base64")],
      [{ token }, Buffer.from(`:${token}`).toString("base64")],
      [{ cookie: `sid=${token}; a=b` }, token],
      [{ dsn: "host=db.example.net password=short-1 user=reader" }, "short-1"],
      [{ url: `jdbc:postgresql://db.example.net/db?user=reader&password=${token}` }, token],
      [{ url: `https://${token}:x-oauth-basic@git.example.net/` }, token],
      [{ url: "https://ab12cd34@git.example.net/" }, "ab12cd34"],
      [{ uri: "mongodb://u:p?ss#w1@a.example.net:1,b.example.net:2/db" }, "p?ss#w1"],
      [{ keys: `first-one, ${token}` }, token],
      [{ json: JSON.stringify({ secret: { value: "short-9" }, session_id: token, password: 12345678 }) }, "short-9"],
      [{ json: JSON.stringify({ session_id: token }) }, token],
      [{ json: JSON.stringify({ password: 12345678 }) }, "12345678"],
      [{ pin: 12345678 }, "12345678"],
    ];
    for (const [credentials, secret] of cases) expect(hideValues(credentials)(`before ${secret} after`), JSON.stringify(credentials)).toBe("before [hidden] after");
    expect(hideValues({ dsn: "host=db.example.net password=short-1 user=reader" })("reader on db.example.net")).toBe("reader on db.example.net");
  });

  it("hides a key whose line breaks were lost", () => {
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim();
    const line = pem.split("\n")[3]!;
    for (const between of [" ", "\\n", "\r\n"]) expect(hideValues({ key: pem.replaceAll("\n", between) })(`before ${line} after`)).toBe("before [hidden] after");
  });

  it("hides a value as Python, Go and a URL's password write it", () => {
    const value = `ab/c*d(e)'!ä"<&>1`;
    const quote = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const url = new URL("https://h/");
    url.password = value;
    const hide = hideValues({ value });
    for (const form of [quote, quote.replaceAll("%2F", "/"), url.password, `ab/c*d(e)'!\\u00e4\\"<&>1`, `ab/c*d(e)'!ä\\"\\u003c\\u0026\\u003e1`]) expect(hide(`before ${form} after`), form).toBe("before [hidden] after");
  });

  it("hides of the headers only those that sign in", () => {
    const token = randomUUID();
    const hide = hideValues({ token }, { Authorization: `Custom ${token}/1`, Accept: "application/json", "X-Read-Only": "true" });
    expect(hide(`Custom ${token}/1: application/json, true`)).toBe("[hidden]: application/json, true");
  });

  it("takes many fields, and refuses values nested too deep", () => {
    const nest = (depth: number): unknown => (depth ? { a: nest(depth - 1) } : "value-1");
    expect(hideValues({ a: nest(10) })("value-1")).toBe("[hidden]");
    expect(() => hideValues({ a: nest(5_000) })).toThrow("nested too deep");
    const brackets = "[".repeat(5_000) + "]".repeat(5_000);
    expect(hideValues({ brackets })(`before ${brackets} after`)).toBe("before [hidden] after");
    const started = performance.now();
    expect(hideValues(Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`f${i}`, `value-${i}-`])))("value-1999-")).toBe("[hidden]");
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("takes values it can't parse", () => {
    const hide = hideValues({ a: "{not json", b: "https://%zz:%zz@x", c: "://", d: "https://", e: "[1, null, true]" });
    expect(hide("plain text")).toBe("plain text");
  });
});
