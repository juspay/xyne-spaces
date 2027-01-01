import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const TREES = ["../src", "../../../packages/xyne-claw-shared/src", "../../xyne-claw-auth/backend/src", "../../xyne-claw-mcp-service/src", "../../../packages/xyne-claw-mcp-common/src"].map((p) => fileURLToPath(new URL(p, import.meta.url)));

/**
 * Values that hold what a person, a model or a provider wrote, or a name one of them chose. A plain
 * `name` counts; `tool.name` and the like are names from the code, so such a value is listed with its owner.
 * The scan can't see a value copied into another variable, the text inside an error's message, an argument of a
 * method other than JSON's, nor a logger under another name than those of isLogger.
 */
const TEXT_NAMES = new Set([
  "task", "question", "query", "prompt", "title", "command", "claim", "problems", "toolLabel", "name", "task.name", "file.name", "decision.reason",
  "answer", "refusal", "generated_for", "lastRetryReason", "notGranted", "serverTypes", "providers",
  "body", "raw", "rawContent", "rawOutput", "content", "fallbackContent", "lastFallbackUnderlying", "argsRaw", "text", "errorText", "preview", "errorMessage",
  "fileName", "relPath", "relativePath", "safePath", "forwarded", "userName", "senderName", "channelName", "userEmail", "email", "handle", "human",
  "filename", "filePath", "originalName", "displayName", "fullName", "agentName", "conversationTitle", "searchQuery", "searchQueries", "queries",
  "userMessage", "reply", "responseText", "bodyText", "errBody", "errText", "snippet", "description", "subject", "args", "params", "payload",
  "emptyReasonDetail", "validationError", "attachment.name", "user.name", "channel.name", "agent.name",
]);

/** `file: value` pairs that hold no such text. */
const ALLOWED = new Set([
  "claw/tool-output.ts: name", // made from the tool's name, the time and a random id
  "claw/routes/task-commands-internal.ts: name", // a task command from the code's own list
  "claw/routes/run.ts: command", // the same
  "shared/checked-logger.ts: text", // a text known when the code is compiled, or a template's strings
  "shared/mcp/xyne-spaces-client.ts: safePath", // a Spaces API path without its query
  "claw/plan-gate.ts: decision.reason", // one of the code's own PlanGateReason values
  "claw/storage.ts: fileName", // a debug run's file, named by the code
  "claw/storage.ts: relPath", // the same
  // A subagent's name is its key, as an agent's slug is.
  "auth/lib/agent-tools-apply.ts: name",
  "auth/lib/subagent-resolver.ts: name",
  "auth/repositories/subagentDefinitionRepository.ts: name",
  "auth/routes/subagents.ts: name",
  // A command from the code's own list or an admin's loop command.
  "auth/lib/local-harness.ts: name",
  "auth/lib/webhook-commands/signed.ts: command",
  "auth/loop-graph/specs/experiment.ts: command",
  "auth/routes/webhook.ts: command",
  "auth/surfaces/slack/routes/commands.ts: command",
  "auth/lib/webhook-commands/debug.ts: name", // a debug run's file, named by the code
  "auth/routes/run-stream.ts: providers", // a speed profile of the code's own list
  "auth/services/usage-patterns/synthesize.ts: name", // an environment variable and its value
  "auth/services/usage-patterns/synthesize.ts: raw",
  "mcp-service/places.ts: name", // a place for a server process
  "mcp-service/shared-state.ts: name", // a Redis connection of this service
]);

/** Functions whose result holds none of the text they are given. */
const SAFE = new Set(["errorForLog", "replyForLog", "mimeForLog", "logReply", "logError", "Boolean", "Number"]);

const isLogger = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ? /^(?:c?log|logger|console|logErr|sandboxLog)$/.test(node.text) : ts.isPropertyAccessExpression(node) && /^log(?:ger)?$/.test(node.name.text) && node.expression.getText() !== "Math";

function isLogCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && /^(?:info|warn|error|debug|log)$/.test(callee.name.text) && isLogger(callee.expression)) return true;
  return isLogger(callee);
}

/** The names of the values an expression prints; a length or a condition isn't one. */
function printed(node: ts.Node): string[] {
  if (ts.isPrefixUnaryExpression(node) || ts.isTypeOfExpression(node)) return [];
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const from = node.expression;
    const owner = ts.isIdentifier(from) ? from.text : ts.isPropertyAccessExpression(from) ? from.name.text : "";
    return [`${owner}.${node.name.text}`, ...(node.name.text === "name" ? [] : [node.name.text])];
  }
  if (ts.isAsExpression(node)) return printed(node.expression);
  if (ts.isConditionalExpression(node)) return [...printed(node.whenTrue), ...printed(node.whenFalse)];
  if (ts.isShorthandPropertyAssignment(node)) return [node.name.text];
  if (ts.isPropertyAssignment(node)) return printed(node.initializer);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.getText();
    if (/^(?:[=!]==?|[<>]=?|in|instanceof)$/.test(operator)) return [];
    const either = ["+", "??", "||"].includes(operator);
    return [...(either ? printed(node.left) : []), ...printed(node.right)];
  }
  if (ts.isElementAccessExpression(node)) return ts.isStringLiteral(node.argumentExpression) ? [node.argumentExpression.text] : printed(node.expression);
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee)) return SAFE.has(callee.text) ? [] : node.arguments.flatMap(printed);
    if (!ts.isPropertyAccessExpression(callee)) return [];
    if (/^(?:includes|startsWith|endsWith|indexOf|test|search|some|every|has|keys|localeCompare)$/.test(callee.name.text)) return [];
    if (callee.expression.getText() === "JSON") return node.arguments.slice(0, 1).flatMap(printed);
    // `x.slice(0, 80)` prints x, `xs.map((x) => x.claim)` its claims (a plain `x.name` counts as `x.name`), `res.text()` its text.
    return [callee.name.text, ...printed(callee.expression), ...node.arguments.flatMap((a) => (ts.isArrowFunction(a) ? printed(a.body) : []))];
  }
  if (ts.isLiteralExpression(node) || ts.isFunctionLike(node)) return [];
  const inner: string[] = [];
  ts.forEachChild(node, (child) => void inner.push(...printed(child)));
  return inner;
}

function textInLogCalls(code: string): Array<{ line: number; name: string }> {
  const source = ts.createSourceFile("a.ts", code, ts.ScriptTarget.Latest, true);
  const found: Array<{ line: number; name: string }> = [];
  const visit = (node: ts.Node): void => {
    // The checked logger prints as they are only the texts in logId(...).
    if (ts.isCallExpression(node) && (isLogCall(node) || node.expression.getText() === "logId")) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const name of new Set(node.arguments.flatMap(printed))) if (TEXT_NAMES.has(name)) found.push({ line, name });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("the scan sees the text a log call prints", () => {
  const names = (code: string) => textInLogCalls(code).map((f) => f.name);
  expect(names("log(`from ${senderName ?? '(none)'} in ${channelName}`)")).toEqual(["senderName", "channelName"]);
  expect(names("clog.warn(`bad: ${raw.slice(0, 200)}`)")).toEqual(["raw"]);
  expect(names("opts.log.info('x', { fileName, n: a.query })")).toEqual(["fileName", "query"]);
  expect(names("log.warn(`x ${(await res.text()).slice(0, 9)} ${JSON.stringify(content.trim())} ${errors.map((e) => e.claim).join()}`)")).toEqual(["text", "content", "claim"]);
  expect(names("log.info(`n=${task.length} has=${Boolean(userName)} ${title ? 'y' : 'n'} ${replyForLog(body)} ${tool.id}`)")).toEqual([]);
  expect(names("log.info(`${task.name} ${tool.name}`)")).toEqual(["task.name"]);
  expect(names("log(`${!title} ${typeof body} ${raw === text} ${prompt.includes('x')} ${/x/.test(command)}`)")).toEqual([]);
  expect(names("logErr(answer); sandboxLog.info(file.name); this.logger.warn(refusal)")).toEqual(["answer", "file.name", "refusal"]);
  expect(names("log(`${truncate(task, 80)} ${decision.reason} ${ctx.file.name} ${(p as { title: string }).query}`)")).toEqual(["task", "decision.reason", "file.name", "query"]);
  expect(names("log(`${items.some((i) => i.text)} ${text.search(/x/)}`)")).toEqual([]);
  expect(names("log.warn('x', { ...payload }); log.info(`${user.name} ${agent.slug}`)")).toEqual(["payload", "user.name"]);
  expect(names("send(fileName); Math.log(raw); catalog(name); dialog.log2(text)")).toEqual([]);
});

test("the scan sees the text a checked line marks as an id", () => {
  const names = (code: string) => textInLogCalls(code).map((f) => f.name);
  expect(names("log.info`made ${logId(title)} of ${prompt}`")).toEqual(["title"]);
  expect(names("log.child({ from: logId(file.name) }).warn`${logId(tool.id)} ${logId(tool.name)}`")).toEqual(["file.name"]);
});

test("log calls print ids, counts, types and codes, not text", () => {
  const found: string[] = [];
  let files = 0;
  for (const [i, root] of TREES.entries()) {
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      const code = readFileSync(join(root, file), "utf8");
      files += 1;
      const where = `${["claw", "shared", "auth", "mcp-service", "mcp-common"][i]}/${file.replaceAll("\\", "/")}`;
      for (const { line, name } of textInLogCalls(code)) if (!ALLOWED.has(`${where}: ${name}`)) found.push(`${where}:${line} prints ${name}: log its length or code, or add it to ALLOWED`);
    }
  }
  expect(files).toBeGreaterThan(200);
  expect(found).toEqual([]);
}, 60_000);
