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

it("masks what names a person or signs in, and leaves the rest of the line", () => {
  const [password, body] = [random(12), random(60)];
  log.info(`signed in as first.last+x@mail.example.com, from redis://user:${password}@cache:6379/0`);
  log.info(`-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n-----END ${"PRIVATE"} KEY----- read`);
  log.info("runs as claw@some-project.iam.gserviceaccount.com with pkg@1.2.3");
  expect(lines[0]).toContain("signed in as <email>, from redis://<redacted>@cache:6379/0");
  expect(lines[1]).not.toContain(body);
  expect(lines[1]).toContain("read");
  expect(lines[2]).toContain("claw@some-project.iam.gserviceaccount.com with pkg@1.2.3");
});

it("masks a signed token wherever it stands", () => {
  const token = `eyJ${random(20)}.eyJ${random(40)}.${random(43)}`;
  for (const line of [token, `token=${token}`, `x-${token} end`, `"${token}"`, `got ${token}, then`]) {
    log.info(line);
    expect(lines.at(-1)).not.toContain(token.slice(0, 20));
  }
  expect(lines[2]).toContain("x-<redacted token> end");
});

it("leaves the fields after an address with a port", () => {
  log.info('{"url":"https://claw.internal:8443","run":"cmd1","status":502,"by":"a@b.co"}');
  expect(lines[0]).toContain('{"url":"https://claw.internal:8443","run":"cmd1","status":502,"by":"<email>"}');
});

it("masks a password that holds a quote", () => {
  const url = `postgres://user:${"q".repeat(6)}"ss@db:5432/x`;
  log.info(url);
  log.info(JSON.stringify({ url, run: "cmd1" }));
  for (const line of lines) expect(line).toContain("postgres://<redacted>@db:5432/x");
  expect(lines[1]).toContain('"run":"cmd1"');
});

it("masks a long line in little time", () => {
  const started = performance.now();
  for (const part of ["-eyJaaaaaaaa.", "eyJ-", "a.b@", "x://a:", "a".repeat(13)]) log.info(part.repeat(20_000));
  expect(performance.now() - started).toBeLessThan(2_000);
});

it("masks a text in a field named for a secret, at any depth", () => {
  const value = random(8);
  const names = ["authorization", "sessionToken", "clientSecret", "dbPassword", "litellmApiKey", "refresh_token", "ACCESS_TOKEN", "CLIENT_SECRET", "x-api-key", "sessionCookie", "proxyAuthorization", "openaiAPIKey"];
  log.info("fields", { ...Object.fromEntries(names.map((n) => [n, value])), headers: { "set-cookie": value, Cookie: value } });
  expect(lines).toHaveLength(1);
  const fields = lastFields();
  for (const name of names) expect(fields, name).toHaveProperty([name], "<redacted>");
  expect(fields["headers"]).toEqual({ "set-cookie": "<redacted>", Cookie: "<redacted>" });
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
