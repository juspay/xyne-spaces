import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error a script without types
import { isChecked, LISTED, printLogValues } from "../scripts/log-values.mjs";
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
    expect(printed("const where = `part ${n}`; { const n = title; log.info(`${where} ${n}`) }", given)).toEqual(["part 2 3 chars"]);
    expect(printed("const where = ok\n  ? `part ${n}`\n  : 'none'; log.info(`${where}`)", given)).toEqual(["part 2"]);
    const reason = "const reason = event.status !== undefined ? `status=${event.status}` : `error=${event.error instanceof Error ? event.error.message : String(event.error)}`; log.info(`${reason}`)";
    expect(printed(reason, { event: { status: 429 } })).toEqual(["status=429"]);
    expect(printed(reason, { event: { error: new Error("HTTP 503: a sentence") } })).toEqual(["error=Error 503"]);
    expect(printed("let where = `part ${n}`; log.info(`${where}`)", given)).toEqual(["6 chars"]);
  });

  it("such a text is the one the const had, whatever changed since", () => {
    expect(printed("let cur = { id: 'a' }; const at = `on ${cur.id}`; cur = undefined; log.info(`${at}`)")).toEqual(["on a"]);
    expect(printed("const s = { status: 'queued' }; const was = `from ${s.status}`; s.status = 'done'; log.info(`${was} to ${s.status}`)")).toEqual(["from queued to done"]);
    expect(printed("let i = 0; const at = `n ${i++}`; log.info(`${at} ${i}`)")).toEqual(["3 chars 1"]);
  });

  it("a nearer name is not that const", () => {
    expect(printed("const err = 'our text'; try { throw new Error('HTTP 503') } catch (err) { log.info(`${err}`) }")).toEqual(["Error 503"]);
    for (const code of ["for (const at of [title]) log.info(`${at}`)", "((at) => log.info(`${at}`))(title)", "switch (1) { case 1: const at = title; log.info(`${at}`) }", "{ const { at } = { at: title }; log.info(`${at}`) }"]) {
      expect(printed(`const at = 'our text'; ${code}`, { title: "abc" })).toEqual(["3 chars"]);
    }
  });

  it("an object prints at most 50 fields, and bytes their number", () => {
    const given = { big: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`f${i}`, i])), bytes: new Uint8Array(5) };
    const [, fields, bytes] = printed("log.info('x', big, bytes)", given);
    expect(Object.keys(fields as object)).toHaveLength(50);
    expect(bytes).toBe("5 bytes");
  });

  it("nothing makes a line fail", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(printed("log.info(`${title} ${runId}`, more)", { title: proxy, runId: proxy, more: proxy })).toEqual(["unreadable value unreadable value", "unreadable value"]);
  });
});

describe("names", () => {
  const how = (value: string): string => /__log\.(\w+)\(/.exec(made(`log.info(\`\${${value}}\`)`))?.[1] ?? "as it is";

  it.each(["title", "name", "user.name", "fileName", "file.name", "displayName", "email", "message", "content", "text", "statusText", "body", "prompt", "query", "question", "answer", "reply", "note", "summary", "description", "reason", "url", "label", "subject", "topic", "subsystem", "token", "accessToken", "secret", "password", "apiKey", "passport", "report", "support", "laptop", "alarm", "unpaid", "x", "title.trim()", "text.slice(0, 20)", "text.replace(/a/, '')", "String(title)", "build(x)"])("%s is a value", (name) => expect(how(name)).toBe("value"));

  it.each(["id", "runId", "orgID", "userIds", "agentSlug", "agent.slug", "status", "res.statusCode", "errorCode", "tool.name", "toolName", "jobName", "sessionKey", "MAX_RUNS", "port", "kid", "runId.slice(0, 8)", "String(runId)", "getOrgId(req)", "ids.filter(Boolean)"])("%s is an id", (name) => expect(how(name)).toBe("id"));

  it.each(["err", "err.message", "errMsg(err)", "lastError", "result.error", "errorReason", "err?.message ?? 'none'"])("%s is an error", (name) => expect(how(name)).toBe("error"));
});

describe("which calls", () => {
  it("every logger, optional and child ones too", () => {
    for (const logger of ["log", "clog", "logger", "ctx.log", "this.logger", "console", "log?", 'createLogger("a")', "getAppLogger()", "log.child({ id: 1 })"]) {
      expect(made(`${logger}.warn(\`\${title}\`)`)).toBe(`${logger}.warn(\`\${__log.value(title)}\`)`);
    }
    expect(made("if (log.isLevelEnabled('debug')) log.debug(`${title}`)")).toContain("__log.value(title)");
    expect(made("send(`${title}`); Math.log(x); users.list(`${title}`)")).toBe("send(`${title}`); Math.log(x); users.list(`${title}`)");
  });

  it("a level chosen at run time, a child's fields and stderr too", () => {
    expect(made('logger[ok ? "info" : "warn"]("x", { title })')).toBe('logger[ok ? "info" : "warn"]("x", { title: __log.value(title) })');
    expect(made("run(log.child({ runId, title }))")).toBe("run(log.child({ runId: __log.id(runId), title: __log.value(title) }))");
    expect(made("process.stderr.write(`${title}\\n`)")).toBe("process.stderr.write(`${__log.value(title)}\\n`)");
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
    ["console.log handed on", "list.forEach(console.log)"],
    ["the console handed on", "run({ logger: console })"],
    ["another kind of line", "console.table(list)"],
  ])("the build stops at %s", (_what, code) => expect(() => made(`\n${code}`)).toThrow(/apps\/a\/src\/a\.ts:2: [^]*add it to ALLOWED/));
});

it("the services' log calls can all be checked, and every listed place is still there", () => {
  const trees = ["apps/xyne-claw-auth/backend", "apps/xyne-claw", "apps/xyne-claw-mcp-service", "packages/xyne-claw-shared", "packages/storage", "packages/redis-iam", "packages/litellm-client", "packages/kata-sdk"];
  const files = trees.flatMap((t) => readdirSync(path.join(REPO, t, "src"), { recursive: true, encoding: "utf8" }).map((file) => `${t}/src/${file}`));
  const seen = { calls: 0, values: [], used: new Set<string>() };
  for (const file of files) {
    const at = path.join(REPO, file);
    if (isChecked(at)) printLogValues(readFileSync(at, "utf8"), at, seen);
  }
  expect(seen.calls).toBeGreaterThan(2000);
  const gone = (LISTED as string[]).filter((place) => !seen.used.has(place));
  expect(gone, "no log call has these any more: change or remove them in packages/xyne-claw-shared/scripts/log-values.mjs (ID_HERE, ALLOWED)").toEqual([]);
}, 60_000);

it("a listed place is that value or call only, in the source and as built", () => {
  const at = (text: string, file = "packages/storage/src/x.ts") => () => made(`log.info(${text})`, file);
  expect(made("const clog = (m) => 1; log.info(m)", "apps/xyne-claw/src/routes/attachments.ts")).toContain("log.info(m)");
  expect(at("message", "apps/xyne-claw/src/routes/attachments.ts")).toThrow("attachments.ts:1");
  expect(at("makeLine(x)", "apps/xyne-claw/src/routes/attachments.ts")).toThrow("attachments.ts:1");
  const built = "packages/litellm-client/dist/index.js";
  expect(made("log.info(`${event.label} ${label}`)", built)).toBe("log.info(`${__log.id(event.label)} ${__log.value(label)}`)");
});
