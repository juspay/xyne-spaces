import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import winston from "winston";
import { createLogger, logger } from "./logger.js";

const lines: string[] = [];
const transport = new winston.transports.Stream({
  stream: new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  }),
});
const log = createLogger("test");
const random = (length: number) => Array.from({ length }, () => Math.floor(Math.random() * 36).toString(36)).join("");

/** The fields after the last line's message. */
const lastFields = () => JSON.parse(lines.at(-1)!.replace(/^[^{]*/, "")) as Record<string, unknown>;

beforeEach(() => {
  lines.length = 0;
  logger.add(transport);
});
afterEach(() => void logger.remove(transport));

it("masks token-shaped values in a line, its fields and an error", () => {
  const values = [`gh${"p"}_${random(36)}`, `s${"k"}-${random(6)}-${random(40)}`];
  for (const value of values) {
    log.info(`got ${value} here`);
    log.info("fields", { nested: { note: `got ${value}` } });
    log.error("failed", new Error(`got ${value}`));
  }
  const output = lines.join("");
  expect(lines).toHaveLength(6);
  for (const value of values) expect(output).not.toContain(value);
  expect(output).toContain("here");
});

it("masks a value whole, whichever rule knows its start", () => {
  const end = random(30);
  log.info(`got s${"k"}-${random(20)}-${end} here`);
  log.info(`Bearer ${random(18)}+${end}/${random(10)}`);
  log.info(`Bearer ${random(5_000)}${end}`);
  expect(lines).toHaveLength(3);
  expect(lines.join("")).not.toContain(end);
});

it("cuts a long text at a space and says how long it was, in little time", () => {
  log.info(`${"word ".repeat(3_000)}end`);
  expect(lines[0]).toContain("word… (15003 chars)");
  const started = performance.now();
  log.info("x", { note: `${"-eyJaaaaaaaa".repeat(800)} ${"-eyJaaaaaaaa".repeat(20_000)}` });
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(lastFields()["note"]).toMatch(/^-eyJa.*a… \(249601 chars\)$/);
});

it("keeps the end of a long text, without a value or a key it would cut", () => {
  const value = random(30);
  const filler = "word ".repeat(3_000);
  log.info(`${filler}the reason\n    at run (a.ts:1:1)`);
  expect(lines[0]).toContain("(15032 chars) … word");
  expect(lines[0]).toContain("the reason\n    at run (a.ts:1:1)");
  // The word before each value falls just outside the part that is kept.
  for (let after = 1_960; after <= 2_000; after += 5) log.info(`${filler}Basic ${value} ${"w ".repeat(after / 2 - 16)}`);
  const line = `${random(60)}\n`;
  const key = (body: string) => `${filler}-----BEGIN ${"PRIVATE"} KEY-----\n${body}`;
  log.info(key(line.repeat(100)));
  log.info(`${key(line.repeat(100))}-----END ${"PRIVATE"} KEY-----\nthe reason`);
  expect(lines.join("")).not.toContain(value);
  expect(lines.join("")).not.toContain(line.trim());
  expect(lines.at(-1)).toContain("the reason");
});

it("masks a message that isn't a text", () => {
  const value = random(40);
  log.info({ token: value, note: `Bearer ${value}` } as unknown as string);
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain(value);
});

it("masks a text in a field named for a secret, at any depth", () => {
  const value = random(8);
  const names = ["authorization", "sessionToken", "clientSecret", "dbPassword", "litellmApiKey", "refresh_token", "ACCESS_TOKEN", "CLIENT_SECRET", "x-api-key", "sessionCookie", "proxyAuthorization", "openaiAPIKey"];
  log.info("fields", { ...Object.fromEntries(names.map((n) => [n, value])), headers: { "set-cookie": [value, value], Cookie: value } });
  expect(lines).toHaveLength(1);
  const fields = lastFields();
  for (const name of names) expect(fields, name).toHaveProperty([name], "<redacted>");
  expect(fields["headers"]).toEqual({ "set-cookie": ["<redacted>", "<redacted>"], Cookie: "<redacted>" });
});

it("leaves codes, numbers and other fields as they are", () => {
  log.info("usage tokens=1234567", { code: "ECONNRESET", inputTokens: 5, token: 7, hasSecret: true, OLD_TOKEN: [1], userId: "u1" });
  expect(lines[0]).toContain("usage tokens=1234567");
  const fields = lastFields();
  expect(fields["code"]).toBe("ECONNRESET");
  expect(fields["inputTokens"]).toBe(5);
  expect(fields["token"]).toBe(7);
  expect(fields["hasSecret"]).toBe(true);
  expect(fields["OLD_TOKEN"]).toEqual([1]);
  expect(fields["userId"]).toBe("u1");
});

it.each(["botToken=missing", "token: ECONNREFUSED", `gave up token=${randomUUID()}`, "password authentication failed"])("leaves the words of %s as they are", (line) => {
  log.info(line);
  expect(lines[0]).toContain(line);
});
