import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a script without types
import { LISTED, printLogValues } from "../scripts/log-values.mjs";
import * as logValues from "./log-values.js";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const IMPORT = /^import \* as __log from "[^"]*"; /;

/** The code as the build makes it, without its import. */
const made = (code: string, file = "apps/a/src/a.ts"): string => (printLogValues(code, path.join(REPO, file)) as string).replace(IMPORT, "");

/** What `log.info` gets when `code` runs as the build makes it. */
function printed(code: string, values: Record<string, unknown> = {}): unknown[] {
  let got: unknown[] = [];
  const log = { info: (...args: unknown[]) => void (got = args) };
  new Function("__log", "log", ...Object.keys(values), made(code))(logValues, log, ...Object.values(values));
  return got;
}

describe("a line's values", () => {
  const id = randomUUID();
  it.each<[string, Record<string, unknown>, string]>([
    ["`${agentSlug} ${title}`", { agentSlug: "my-agent", title: "a title" }, "my-agent 7 chars"],
    ["`${agentSlug}`", { agentSlug: "two words" }, "9 chars"],
    ["`${ownerId}`", { ownerId: "a@example.com" }, "13 chars"],
    ["`${title} ${n} ${ok} ${none}`", { title: id, n: 3, ok: false, none: undefined }, `${id} 3 false undefined`],
    ["`${title ?? 'none'} ${runId || 'none'}`", { title: null, runId: "" }, "none none"],
    ["`${ok ? `at ${title}` : ''}${!ok} ${title.length}`", { ok: true, title: "abc" }, "at 3 charsfalse 3"],
    ["`${ok && title}`", { ok: true, title: "abc" }, "3 chars"],
    ["'x ' + title + ' y'", { title: "abc" }, "x 3 chars y"],
    ["ok ? 'yes' : `no ${title}`", { ok: false, title: "abc" }, "no 3 chars"],
    ["`${ids.join(', ')}`", { ids: ["a", "b c"] }, "a, 3 chars"],
    ["`${list.join(', ')}`", { list: ["a", "b c"] }, "2 items"],
    ["`${list.map((x) => `${x.id}:${x.title}`).join(' ')}`", { list: [{ id: "a", title: "abc" }] }, "a:3 chars"],
    ["['a', `b=${title}`].join(' ')", { title: "abc" }, "a b=3 chars"],
    ["`${JSON.stringify({ title, n })}`", { title: "abc", n: 1 }, '{"title":"3 chars","n":1}'],
    ["`${JSON.stringify(scores)}`", { scores: { a: 1, b: "a note" } }, '{"a":1,"b":"6 chars"}'],
    ["`${runId.slice(0, 3)} ${title.slice(0, 2)}`", { runId: "abcdef", title: "abcdef" }, "abc 2 chars"],
    ["`${errorForLog(title)}`", { title: "x", errorForLog: () => "HTTP 503" }, "HTTP 503"],
    ["`${req.path}`", { req: { path: "/claw/x?code=abc" } }, "/claw/x"],
  ])("%s", (line, values, text) => expect(printed(`log.info(${line})`, values)).toEqual([text]));

  it("errors are printed with their code, whichever way the call takes them", () => {
    const err = Object.assign(new TypeError("a sentence"), { code: "ECONNRESET" });
    for (const how of ["err", "err.message", "errMsg(err)", "err instanceof Error ? err.message : String(err)", "String(err)"]) {
      expect(printed(`log.info(\`\${${how}}\`, ${how})`, { err, errMsg: String })).toEqual(["TypeError ECONNRESET", "TypeError ECONNRESET"]);
    }
    expect(printed("const why = errMsg(err); log.info(`${why}`)", { err: new Error("HTTP 503: a sentence"), errMsg: (e: Error) => e.message })).toEqual(["503"]);
  });

  it("fields are values too", () => {
    const given = { title: "abc", runId: "r-1", more: { note: "a note" }, err: new Error("HTTP 503") };
    expect(printed("log.info('x', { title, runId, err, n: title.length, ...more, ...(title ? { name: title } : {}) })", given)).toEqual([
      "x", { title: "3 chars", runId: "r-1", err: "Error 503", n: 3, note: "6 chars", name: "3 chars" },
    ]);
    expect(printed("log.info('x', { ...ctx })", { ctx: { userId: "u1", note: "a note" } })).toEqual(["x", { userId: "u1", note: "6 chars" }]);
    expect(printed("log.info('x', more)", given)).toEqual(["x", { note: "6 chars" }]);
  });

  it("a const with a text of our own is that text, with its values printed", () => {
    const given = { title: "abc", n: 2, ok: true };
    expect(printed("const where = `part ${n} of ${title}`; const how = ok ? 'kept' : 'dropped'; log.info(`${where}: ${how}`)", given)).toEqual(["part 2 of 3 chars: kept"]);
    expect(printed("const where = `part ${n}`; { const n = title; log.info(`${where} ${n}`) }", given)).toEqual(["6 chars 3 chars"]);
    expect(printed("let where = `part ${n}`; log.info(`${where}`)", given)).toEqual(["6 chars"]);
  });

  it("nothing makes a line fail", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(printed("log.info(`${title} ${runId}`, more)", { title: proxy, runId: proxy, more: proxy })).toEqual(["unreadable value unreadable value", "unreadable value"]);
  });
});

describe("which calls", () => {
  it("every logger, optional and child ones too", () => {
    for (const logger of ["log", "clog", "logger", "ctx.log", "this.logger", "console", "log?", 'createLogger("a")', "getAppLogger()", "log.child({ id })"]) {
      expect(made(`${logger}.warn(\`\${title}\`)`)).toBe(`${logger}.warn(\`\${__log.value(title)}\`)`);
    }
    expect(made("if (log.isLevelEnabled('debug')) log.debug(`${title}`)")).toContain("__log.value(title)");
    expect(made("send(`${title}`); Math.log(x); users.list(`${title}`)")).toBe("send(`${title}`); Math.log(x); users.list(`${title}`)");
  });

  it("an event's name in place of a text, with fields", () => {
    expect(made("log.info(Event.CACHE_HIT, { title })")).toBe("log.info(__log.id(Event.CACHE_HIT), { title: __log.value(title) })");
  });

  it("a local log function: its calls are changed, not the text it hands on", () => {
    expect(made("const log = (msg) => clog.info(`[${tid}] ${msg}`); log(`${title}`);")).toBe("const log = (msg) => clog.info(`[${__log.id(tid)}] ${msg}`); log(`${__log.value(title)}`);");
  });

  it("lines keep their numbers, and a script its first line", () => {
    const code = "#!/usr/bin/env node\nlog.info(\n  `${title}`,\n);\nnext();";
    const out = printLogValues(code, path.join(REPO, "apps/a/src/a.ts")) as string;
    expect(out.split("\n").map((l) => l.replace(IMPORT, ""))).toEqual(["#!/usr/bin/env node", "log.info(", "  `${__log.value(title)}`,", ");", "next();"]);
  });

  it.each([
    ["a text made elsewhere", "const line = build(title); log.info(line)"],
    ["a text from a function", "log.info(build(title))"],
    ["a text from a parameter", "function report(msg) { log.info(msg) }"],
    ["a list made elsewhere", "log.info(parts.join(' '))"],
    ["spread values", "log.info('x', ...values)"],
    ["a logger under another name", "const out = createLogger('x')"],
    ["a logger of another name", "out.warn(`${title}`)"],
    ["a renamed import", "import { createLogger as make } from 'x'"],
    ["a destructured logger", "const { info } = log"],
    ["a log function handed on", "run(log.info)"],
  ])("the build stops at %s", (_what, code) => expect(() => made(`\n${code}`)).toThrow("apps/a/src/a.ts:2: "));
});

it("the services' log calls can all be checked, and every listed place is still there", () => {
  const trees = ["apps/xyne-claw-auth/backend", "apps/xyne-claw", "apps/xyne-claw-mcp-service", "packages/xyne-claw-shared", "packages/storage", "packages/redis-iam", "packages/litellm-client", "packages/kata-sdk"];
  const files = execFileSync("git", ["ls-files", ...trees.map((t) => `${t}/src`)], { cwd: REPO, encoding: "utf8" });
  const seen = { calls: 0, values: [], used: new Set<string>() };
  for (const file of files.split("\n")) {
    if (/(?<!\.test|\.testkit)\.tsx?$/.test(file) && !file.endsWith("log-values.ts")) printLogValues(readFileSync(path.join(REPO, file), "utf8"), path.join(REPO, file), seen);
  }
  expect(seen.calls).toBeGreaterThan(2500);
  expect((LISTED as string[]).filter((place) => !seen.used.has(place))).toEqual([]);
}, 60_000);

it("a listed place is that value or call only, in the source and as built", () => {
  const at = (text: string, file = "packages/storage/src/x.ts") => () => made(`log.info(${text})`, file);
  expect(made("const clog = (m) => 1; log.info(m)", "apps/xyne-claw/src/routes/attachments.ts")).toContain("log.info(m)");
  expect(at("message", "apps/xyne-claw/src/routes/attachments.ts")).toThrow("attachments.ts:1");
  expect(at("makeLine(x)", "apps/xyne-claw/src/routes/attachments.ts")).toThrow("attachments.ts:1");
  const built = "packages/litellm-client/dist/index.js";
  expect(made("log.info(`${event.label} ${label}`)", built)).toBe("log.info(`${__log.id(event.label)} ${__log.value(label)}`)");
});
