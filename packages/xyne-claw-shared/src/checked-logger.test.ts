import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import winston from "winston";
import { createCheckedLogger, id } from "./checked-logger.js";
import { logger, withLogContext } from "./logger.js";

const lines: string[] = [];
const transport = new winston.transports.Stream({
  stream: new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  }),
});
const log = createCheckedLogger("test", "trace-1");
/** The last line's text, between its component and its fields. */
const text = () => /\[test\] (.*?)(?: \{.*)?\n$/s.exec(lines.at(-1)!)![1];
const fields = () => JSON.parse(lines.at(-1)!.replace(/^[^{]*/, "")) as Record<string, unknown>;

beforeEach(() => {
  lines.length = 0;
  logger.add(transport);
});
afterEach(() => void logger.remove(transport));

const cuid = `c${"m1b2".repeat(6)}`;
const uuid = randomUUID();
const unreadable = Proxy.revocable({}, {});
unreadable.revoke();

describe("a value in a line", () => {
  it.each<[string, unknown, string]>([
    ["number", 12, "12"],
    ["boolean", false, "false"],
    ["null", null, "null"],
    ["undefined", undefined, "undefined"],
    ["bigint", 5n, "5"],
    ["text", "a sentence", "10 chars"],
    ["one word", "word", "4 chars"],
    ["empty text", "", "0 chars"],
    ["uuid", uuid, uuid],
    ["cuid", cuid, cuid],
    ["long word shaped like a cuid", "c".repeat(25), "25 chars"],
    ["text around a cuid", `run ${cuid}`, "29 chars"],
    ["object", { note: "a sentence" }, "object"],
    ["object with a text form", { toString: () => "a sentence" }, "object"],
    ["array", ["a", "sentence"], "2 items"],
    ["function", () => "a sentence", "function"],
    ["date", new Date(0), "1970-01-01T00:00:00.000Z"],
    ["invalid date", new Date("x"), "invalid date"],
    ["error with a code", Object.assign(new TypeError("a sentence"), { code: "ECONNRESET" }), "TypeError ECONNRESET"],
    ["object that can't be read", unreadable.proxy, "unreadable value"],
    ["marked id", id("some-agent"), "some-agent"],
    ["marked key", id("org:mcp/tool_1.v2"), "org:mcp/tool_1.v2"],
    ["marked sentence", id("a sentence"), "10 chars"],
    ["marked address", id("a@example.com"), "13 chars"],
    ["marked long text", id("a".repeat(129)), "129 chars"],
    ["marked number", id(404), "404"],
    ["marked nothing", id(undefined), "undefined"],
    ["marked list", id(["one", "two words"]), "one, 9 chars"],
    ["marked empty list", id([]), "none"],
    ["marked long list", id(Array.from({ length: 22 }, (_, i) => i)), `${Array.from({ length: 20 }, (_, i) => i).join(", ")} and 2 more`],
  ])("%s", (_name, value, printed) => {
    log.info`got ${value} here`;
    expect(text()).toBe(`got ${printed} here`);
    log.info("got", { value });
    expect(String(fields()["value"])).toBe(printed);
  });

  it("an error without a code gives its length and place, not its text", () => {
    log.error`failed: ${new Error("a sentence")}`;
    expect(text()).toMatch(/^failed: Error 10 chars at checked-logger\.test\.ts:\d+$/);
    log.error("failed", { error: new Error("a sentence") });
    expect(lines.join("")).not.toContain("a sentence");
  });

  it("a marked value is checked in a template string and as JSON too", () => {
    expect(`${id("two words")} ${JSON.stringify({ a: id("one"), b: id("two words") })}`).toBe('9 chars {"a":"one","b":"9 chars"}');
  });
});

it("numbers, booleans and null stay such in a field", () => {
  log.info("counts", { n: 3, ok: true, none: null });
  expect(fields()).toMatchObject({ n: 3, ok: true, none: null });
});

it("prints values at the start, at the end and next to each other", () => {
  log.info`${1}${2} and ${3}`;
  expect(text()).toBe("12 and 3");
  log.info`nothing`;
  expect(text()).toBe("nothing");
});

it("keeps the line's own fields and masks a marked token", () => {
  const token = `gh${"p"}_${randomBytes(18).toString("hex")}`;
  withLogContext({ sessionId: "s-1" }, () => log.warn`got ${id(token)}`);
  expect(fields()).toMatchObject({ traceId: "trace-1", sessionId: "s-1" });
  expect(lines[0]).toContain("warn");
  expect(lines[0]).not.toContain(token);
});

it("a child adds its fields, checked, to each line", () => {
  const child = log.child({ runId: cuid, note: "a sentence" }).child({ step: 2 });
  child.info`took ${5} ms`;
  expect(text()).toBe("took 5 ms");
  expect(fields()).toMatchObject({ traceId: "trace-1", runId: cuid, note: "10 chars", step: 2 });
  child.warn("again", { ok: false });
  expect(fields()).toMatchObject({ runId: cuid, step: 2, ok: false });
  log.info("own line");
  expect(fields()).not.toHaveProperty("runId");
});

it("reads no value when the level is off", () => {
  const read = vi.fn(() => "x");
  const value = Object.defineProperty(new Error(), "message", { get: read });
  expect(log.isLevelEnabled("debug")).toBe(false);
  log.debug`got ${value}`;
  log.debug("got", { value });
  expect(read).not.toHaveBeenCalled();
  expect(lines).toEqual([]);
});

it("doesn't throw when a line can't be written", () => {
  const broken = Object.defineProperty({}, "a", { enumerable: true, get: () => { throw new Error("no"); } });
  expect(() => log.info("fields", broken)).not.toThrow();
});
