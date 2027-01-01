import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CheckedLogger, createCheckedLogger } from "./checked-logger.js";
import { recordLog } from "./log-lines.testkit.js";
import { logError, logFixed, logId, logMatch, logReply } from "./log-values.js";
import { createLogger, withLogContext } from "./logger.js";

const log = createCheckedLogger("test", "trace-1");
let seen: ReturnType<typeof recordLog>;
const text = () => seen.text();
const fields = () => seen.fields();
beforeEach(() => void (seen = recordLog()));
afterEach(() => seen.stop());

const cuid = `c${"m1b2".repeat(6)}`;
const uuid = randomUUID();
const twenty = Array.from({ length: 20 }, (_, i) => i);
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
    ["uuid in capitals", uuid.toUpperCase(), uuid.toUpperCase()],
    ["one character less than a cuid", cuid.slice(1), "24 chars"],
    ["one character more than a cuid", `${cuid}a`, "26 chars"],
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
    ["marked id", logId("some-agent"), "some-agent"],
    ["marked key", logId("org:mcp/tool_1.v2"), "org:mcp/tool_1.v2"],
    ["marked sentence", logId("a sentence"), "10 chars"],
    ["marked address", logId("a@example.com"), "13 chars"],
    ["marked text of 128 characters", logId("a+#~".repeat(32)), "a+#~".repeat(32)],
    ["marked longer text", logId("a".repeat(129)), "129 chars"],
    ["marked address with a query", logId("https://h/p?q=1"), "15 chars"],
    ["marked number", logId(404), "404"],
    ["marked nothing", logId(undefined), "undefined"],
    ["marked list", logId(["one", "two words"]), "one, 9 chars"],
    ["marked empty list", logId([]), "none"],
    ["marked list of 20", logId(twenty), twenty.join(", ")],
    ["marked list of 21", logId([...twenty, 20]), `${twenty.join(", ")} and 1 more`],
    ["known words of a text", logMatch("bwrap: not  allowed here", /not\s+allowed/), "not-allowed"],
    ["text without known words", logMatch("a sentence", /not allowed/), "10 chars"],
    ["fixed words", logFixed(twenty.length > 1 ? "more than one" : "one"), "more than one"],
    ["reply with a code", logReply('{"error":{"code":"rate_limit_exceeded","message":"a sentence"}}'), "rate_limit_exceeded"],
    ["reply without a code", logReply("a sentence"), "10 chars"],
    ["text of an error", logError("HTTP 503: a sentence"), "503"],
    ["text of an error without a code", logError("a sentence"), "10 chars"],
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
    expect(seen.lines.join("")).not.toContain("a sentence");
  });

  it("a marked value is checked in a template string too", () => {
    expect(`${logId("one")} ${logId("two words")}`).toBe("one 9 chars");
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
  withLogContext({ sessionId: "s-1" }, () => log.warn`got ${logId(token)}`);
  expect(fields()).toMatchObject({ traceId: "trace-1", sessionId: "s-1" });
  expect(seen.lines[0]).toContain("warn");
  expect(seen.lines[0]).not.toContain(token);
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
  expect(seen.lines).toEqual([]);
});

it("writes each level at its own", () => {
  seen.stop();
  seen = recordLog("debug");
  for (const name of ["error", "warn", "info", "debug"] as const) {
    expect(log.isLevelEnabled(name)).toBe(true);
    log[name]`a line`;
    expect(seen.lines.at(-1)).toContain(name);
  }
});

it("prints its component and trace id if they have the shape of an id", () => {
  createCheckedLogger("other", "two words").info("a line");
  expect(seen.lines[0]).toContain("[other] a line");
  expect(fields()["traceId"]).toBe("9 chars");
});

it("keeps the fields beside a text with a percent sign", () => {
  log.info("100%done", { n: 1 });
  expect(text()).toBe("100%done");
  expect(fields()["n"]).toBe(1);
});

it("a field can't take the name of one of the line's own, nor a name that isn't one", () => {
  log.info("a line", { message: logId("m"), level: 1, component: logId("c"), "two words": 2 });
  expect(seen.lines[0]).toContain("[test] a line");
  expect(fields()).toMatchObject({ message_: "m", level_: 1, component_: "c", field4: 2 });
  expect(seen.lines[0]).not.toContain("two words");
});

it("prints a template with an escape that has no meaning as written", () => {
  log.info`\u ${5} b`;
  expect(text()).toBe("\\u 5 b");
});

it("never throws, and prints what it can read", () => {
  const broken = { n: 1, get a() { throw new Error("a sentence"); } };
  const anything = (value: unknown) => value as never;
  log.info("one", broken);
  expect(fields()).toMatchObject({ n: 1, a: "unreadable value" });
  log.child(broken).info("two");
  expect(fields()).toMatchObject({ n: 1, a: "unreadable value" });
  log.error("three", anything(new TypeError("a sentence")));
  expect(fields()["error"]).toContain("TypeError 10 chars");
  log.error("four", anything("a sentence"));
  expect(fields()["error"]).toBe("10 chars");
  for (const value of [null, undefined, unreadable.proxy]) {
    log.child(anything(value)).info("five", anything(value));
    expect(text()).toBe("five");
  }
});

/** Which calls compile: `tsc` reads this, nothing runs it. */
export function checkedCalls(words: string, count: number, either: "a" | "b", anything: any): void {
  log.info("a fixed text");
  log.info(count > 1 ? "many" : "one");
  log.info(either);
  log.info("a fixed text", { words, count, slug: logId(words) });
  log.info`a ${words} of ${count} for ${logId(words)}`;
  log.child({ slug: logId(words) }).info`a ${words}`;
  // @ts-expect-error a string
  log.info(words);
  // @ts-expect-error a template string with a text
  log.info(`a ${words}`);
  // @ts-expect-error a template string with a number
  log.info(`a ${count}`);
  // @ts-expect-error a template string with fields
  log.info(`a ${words}`, { count });
  // @ts-expect-error a sum
  log.info("a " + words);
  // @ts-expect-error one of two is not fixed
  log.info(count > 1 ? "many" : words);
  // @ts-expect-error a value of any type
  log.info(anything);
  // @ts-expect-error a text as the second argument
  log.info("a fixed text", words);
  // @ts-expect-error an error as the second argument
  log.info("a fixed text", new Error());
  // @ts-expect-error a third argument
  log.info("a fixed text", { count }, count);
  log.info`${logFixed(count > 1 ? "many" : "one")} ${logFixed(either)}`;
  // @ts-expect-error a text that isn't fixed
  logFixed(words);
  // @ts-expect-error a template, which is for a line
  logFixed`a ${words}`;
  // @ts-expect-error a value of any type
  logFixed(anything);
  // @ts-expect-error a logger that doesn't check
  const other: CheckedLogger = createLogger("other");
  other.info("a fixed text");
}
