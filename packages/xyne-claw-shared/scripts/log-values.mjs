/**
 * What the build does to the log calls of our code, so that a line holds ids, counts and codes:
 *
 *   log.warn(`[run] ${agent.slug}: ${title}`, err)
 *   log.warn(`[run] ${__log.id(agent.slug)}: ${__log.value(title)}`, __log.arg(err))      // my-agent: 14 chars
 *
 * src/log-values.ts prints the values. A value goes through `id` when its name is in ID_NAME, an error
 * through `error`, what a helper of SAFE returns stays, and all else goes through `value`. Lines keep
 * their numbers. A call that can't be taken apart stops the build, with its file and line; ALLOWED
 * lists the ones that were read.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const HELPERS = path.join(REPO, "packages/xyne-claw-shared/src/log-values.ts");

/** The last word of a name whose value is an id, or a word from our own code. */
const ID_NAME =
  /(?:^|[a-z\d_])(?:ids?|uid|sid|tid|slugs?|status|state|kind|type|mode|phase|stage|step|op|action|event|outcome|finish_?reason|stop_?reason|error_?reason|code|method|provider|tool|tools|server|surface|role|level|caller|pod|host|port|version|model|cron|hash|jti|sha|signal|purpose|subsystem|route|permission|tool_?name|job_?name|event_?name|query_?name|mutation_?name|request_?path|(?:agent|store|session|row|lock|queue|conversation|idempotency|date)_?key|date_?str|date_?bucket|review_?date|bank|bucket|bucket_?name|rule|provider_?order|provider_?configs|tool_?names|verdict|variant|budget|arm|category|thinking|delegation|callee|(?:command|sub_?agent|server|route|service|env)_?name|sandbox_?command|speed_?override|thinking_?override)$/i;
/** Names with an owner that are keys of our own. */
const ID_OWNED_NAME = /^(?:(?:\w*tool|t|def|server|skill|spec|cmd|event|job|queue|function|e|err|error)\.name|(?:target|session)\.key|taskCommand\.command)$/i;
/** Of these, what a person or a model writes, and what nobody should read. */
const NOT_ID = /(?:token|secret|password|title|content|text|body|screen_?id)/i;
const CONSTANT = /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/;

/** Functions that return nothing of the text they are given. */
const SAFE = new Set(["errorForLog", "replyForLog", "mimeForLog", "matchForLog", "pathForLog", "errKind", "errorKind", "errorName", "redisError", "failureCause", "describePressure", "runErrorClass", "podName", "hostname", "toIso", "timeOf", "toFixed", "toLocaleString", "toISOString"]);
/** Functions that return an error's text: the error itself is printed instead. */
const ERROR_TEXT = new Set(["errMsg", "errText", "errorText", "describeFetchError", "sandboxErr"]);
const ERROR_NAME = /^(?:e|ex|err|error|cause|lastErr|\w*(?:Err|Error|Failure))$/;
/** They clean a value up and return it. */
const SAME_ARGUMENT = new Set(["String", "stringify", "sanitizeForLog", "sanitizeMetricValue", "sanitize"]);
/** They keep what kind of value they are called on. */
const SAME_VALUE = new Set(["slice", "substring", "trim", "toString", "toLowerCase", "toUpperCase", "padStart", "padEnd", "filter", "sort", "reverse", "flat", "concat", "values", "keys", "from"]);

const LOGGER_NAME = /^(?:console|\w*[lL]og(?:ger)?)$/;
/** Functions that write a line: each call of one is a log call. */
const LOG_FUNCTION = /^(?:c?log|logErr)$/;
const LEVEL = /^(?:info|warn|error|debug)$/;

/** `file: value` whose name says nothing and that holds an id or one of our own codes: also ids. */
const ID_HERE = new Set([
  "apps/xyne-claw-auth/backend/src/routes/mcp.ts: u.reason",
  "apps/xyne-claw-auth/backend/src/routes/agent-chat.ts: prepared.reason",
  "apps/xyne-claw-auth/backend/src/routes/agent-chat.ts: handoff.reason",
  "apps/xyne-claw-auth/backend/src/routes/run-stream.ts: handoff.reason",
  "apps/xyne-claw-auth/backend/src/routes/run-stream.ts: profile.providers",
  "apps/xyne-claw-auth/backend/src/routes/sandbox-access.ts: reason",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: r.reason",
  "apps/xyne-claw-auth/backend/src/queue/usage-pattern-worker.ts: outcome.skipped",
  "apps/xyne-claw-auth/backend/src/db.ts: first.in",
  "apps/xyne-claw-auth/backend/src/db.ts: first.field",
  "apps/xyne-claw-auth/backend/src/lib/service-assertion.ts: result.iss",
  "apps/xyne-claw-auth/backend/src/lib/conversation-artifacts.ts: input.refService",
  "apps/xyne-claw/src/suggest-connectors.ts: known",
  "apps/xyne-claw/src/suggest-providers.ts: known",
  "apps/xyne-claw/src/session-store.ts: decision",
  "apps/xyne-claw/src/plan-gate.ts: decision.reason",
  "apps/xyne-claw/src/routes/run.ts: u.reason",
  // Fixed words of the code, pods, services and ids under names that elsewhere can hold a person's words.
  "apps/xyne-claw-auth/backend/src/lib/agent-tools-apply.ts: changed",
  "apps/xyne-claw-auth/backend/src/lib/claw-fetch.ts: label",
  "apps/xyne-claw-auth/backend/src/lib/conversation-artifact-signals.ts: label",
  "apps/xyne-claw-auth/backend/src/lib/cron-leader-lock.ts: owner",
  "apps/xyne-claw-auth/backend/src/lib/cron-leader-lock.ts: holder",
  "apps/xyne-claw-auth/backend/src/lib/llm-slot.ts: label",
  "apps/xyne-claw-auth/backend/src/lib/run-callbacks.ts: label",
  "apps/xyne-claw-auth/backend/src/queue/digital-twin-backfill-worker.ts: source",
  "apps/xyne-claw-auth/backend/src/queue/usage-pattern-worker.ts: trigger",
  "apps/xyne-claw-auth/backend/src/retry.ts: label",
  "apps/xyne-claw-auth/backend/src/routes/agents.ts: label",
  "apps/xyne-claw-auth/backend/src/routes/connections.ts: label",
  "apps/xyne-claw-auth/backend/src/routes/control-center-twin-metrics.ts: label",
  "apps/xyne-claw-auth/backend/src/routes/loop-commands.ts: row.template",
  "apps/xyne-claw-auth/backend/src/routes/loop-commands.ts: activated",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: src.label",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: mentioned",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: step.holder",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: holder",
  "apps/xyne-claw-auth/backend/src/services/digitalTwinDailyCron.ts: source",
  "apps/xyne-claw-auth/backend/src/services/memoryHygieneService.ts: cluster.canonical",
  "apps/xyne-claw-auth/backend/src/services/twinMentionIntake.ts: mentioned",
  "apps/xyne-claw-auth/backend/src/services/twinMentionIntake.ts: decision.source",
  "apps/xyne-claw-auth/backend/src/services/userMemoryCuratorClient.ts: source",
  "apps/xyne-claw/src/agent.ts: debugThinking.source",
  "apps/xyne-claw/src/judge-site.ts: spec.site",
  "apps/xyne-claw/src/routes/debug.ts: owner",
  "apps/xyne-claw/src/routes/run.ts: agent",
  "apps/xyne-claw/src/routes/run.ts: scope",
  "apps/xyne-claw/src/routes/schema/common.ts: label",
  "apps/xyne-claw/src/routes/workflow-sandbox.ts: cfg.template",
  "apps/xyne-claw/src/routes/workflow-sandbox.ts: parsed.language",
  "apps/xyne-claw/src/run-queue-worker.ts: agent",
  "apps/xyne-claw/src/session-store.ts: source",
  "apps/xyne-claw/src/stream-model-fallback.ts: opts.label",
  "apps/xyne-claw-mcp-service/src/app.ts: label",
  "apps/xyne-claw-mcp-service/src/pool.ts: owner",
  "apps/xyne-claw-mcp-service/src/pool.ts: session.owner",
  "packages/litellm-client/src/index.ts: event.label",
  // A subagent's name is its key, as an agent's slug is; a command is one of the code's or an admin's.
  "apps/xyne-claw-auth/backend/src/lib/agent-tools-apply.ts: name",
  "apps/xyne-claw-auth/backend/src/lib/subagent-resolver.ts: name",
  "apps/xyne-claw-auth/backend/src/lib/local-harness.ts: name",
  "apps/xyne-claw-auth/backend/src/repositories/subagentDefinitionRepository.ts: name",
  "apps/xyne-claw-auth/backend/src/routes/subagents.ts: req.params.name",
  "apps/xyne-claw-auth/backend/src/routes/loop-commands.ts: row.name",
  "apps/xyne-claw-auth/backend/src/routes/webhook.ts: command",
  "apps/xyne-claw-auth/backend/src/lib/webhook-commands/signed.ts: command",
  "apps/xyne-claw-auth/backend/src/surfaces/slack/routes/commands.ts: command",
  "apps/xyne-claw/src/routes/task-commands-internal.ts: name",
  "apps/xyne-claw-mcp-service/src/places.ts: name",
  "apps/xyne-claw-mcp-service/src/shared-state.ts: name",
  "apps/xyne-claw-mcp-service/src/main.ts: verifier.callerNames",
  "apps/xyne-claw-mcp-service/src/pool.ts: args.name",
  "apps/xyne-claw-mcp-service/src/pool.ts: reason",
  "apps/xyne-claw-mcp-service/src/pool.ts: STDERR_CODE.exec(line)?.[0]",
]);
/** Paths of our own routes: printed without what follows a "?". */
const PATH = /^(?:req\.path|scope\.path|path)$/;

/** `file: call or value`: what was read and is fine as it stands. */
const ALLOWED = new Map([
  ["apps/xyne-claw-auth/backend/src/loop-graph/engine.ts: line", "ids and labels of the loops in the code"],
  ["apps/xyne-claw-auth/backend/src/routes/digital-twin.ts: failMsg", "a fixed text of each route"],
  ["apps/xyne-claw-auth/backend/src/routes/webhook.ts: failureLabel", "a fixed text of each command"],
  ["apps/xyne-claw-auth/backend/src/surfaces/slack/identity.ts: slackClient(input.botToken).users.info(", "Slack's users.info"],
  ["apps/xyne-claw-auth/backend/src/middleware/require-auth.ts: logPrefix", "a fixed text of each caller"],
  ["apps/xyne-claw-auth/backend/src/services/orphan-run-finalizer.ts: logPrefix", "a fixed text of each caller"],
  ["apps/xyne-claw-auth/backend/src/lib/spaces-agent-client.ts: what", "a fixed text of each caller"],
  ["apps/xyne-claw-auth/backend/src/routes/chat-projects.ts: what", "a fixed text of each route"],
  ["apps/xyne-claw-auth/backend/src/routes/tool-index.ts: what", "a fixed text of each route"],
  ["apps/xyne-claw-auth/backend/src/acl/guard.ts: why", "a fixed text of each rule"],
  ["apps/xyne-claw-auth/backend/src/lib/start-run.ts: why", "a fixed text of each check"],
  ["apps/xyne-claw-auth/backend/src/middleware/verify-spaces-signature.ts: reason", "a fixed text of each check"],
  ["apps/xyne-claw-auth/backend/src/middleware/verify-spaces-signature.ts: detail", "sizes and the name of a body's form"],
  ["apps/xyne-claw-auth/backend/src/services/digitalTwinPipelineEvents.ts: msg", "a fixed text of each write"],
  ["apps/xyne-claw-auth/backend/src/services/entityExtraction/entityLlmClient.ts: problem", "a fixed text with a count"],
  ["apps/xyne-claw/src/attachment-ingest.ts: why", "a fixed text of each check"],
  ["apps/xyne-claw-mcp-service/src/pool.ts: controller.error(", "a stream's controller"],
  ["packages/xyne-claw-shared/src/mcp/safe-fetch.ts: controller.error(", "a stream's controller"],
  ["apps/xyne-claw/src/judge-site.ts: spec.logged(decision)", "a fixed word of each site, or counts"],
  ["apps/xyne-claw/src/llm-call-metrics.ts: metricLine(", "numbers, a provider, a model and a run's id"],
  ["apps/xyne-claw/src/metrics.ts: parts.join(", "a metric's labels, each one word"],
  ["apps/xyne-claw/src/routes/attachments.ts: m", "a line of the attachment readers, whose calls are log calls"],
  ["apps/xyne-claw/src/routes/run.ts: loopModeLog(", "a loop's fixed text with its round and time left"],
]);

const bare = (node) => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isAwaitExpression(node)) node = node.expression;
  return node;
};
const ownName = (node) => (ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : undefined);

function isLogger(node) {
  node = bare(node);
  if (ts.isCallExpression(node)) {
    const name = ownName(node.expression);
    return /^(?:create|get\w*)Logger$/.test(name ?? "") || (name === "child" && isLogger(node.expression.expression));
  }
  return LOGGER_NAME.test(ownName(node) ?? "");
}

/** The function around `node` that has `name` as a parameter, when calls of that function are log calls themselves. */
function handedOn(node, name) {
  for (let at = node.parent; at; at = at.parent) {
    if (!ts.isFunctionLike(at)) continue;
    const own = at.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name);
    if (!own) continue;
    const holder = at.name ?? (ts.isVariableDeclaration(at.parent) || ts.isPropertyAssignment(at.parent) ? at.parent.name : undefined);
    const called = holder && ts.isIdentifier(holder) ? holder.text : "";
    return LOG_FUNCTION.test(called) || (LEVEL.test(called) && !ts.isVariableDeclaration(at.parent));
  }
  return false;
}

/** What a value is called: `agent.slug`, `getOrgId(req)` → `orgId`, `ids.slice(0, 3)` → `ids`. */
function nameOf(node) {
  node = bare(node);
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const owner = ownName(bare(node.expression));
    return /^(?:name|key|command)$/.test(node.name.text) ? `${owner ?? ""}.${node.name.text}` : node.name.text;
  }
  if (ts.isElementAccessExpression(node)) return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : nameOf(node.expression);
  if (ts.isSpreadElement(node)) return nameOf(node.expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.length ? nameOf(node.elements[0]) : "";
  if (ts.isNewExpression(node)) return node.arguments?.length ? nameOf(node.arguments[0]) : "";
  if (ts.isBinaryExpression(node)) return nameOf(node.left);
  if (!ts.isCallExpression(node)) return "";
  const called = ownName(node.expression) ?? "";
  if (SAME_ARGUMENT.has(called) && node.arguments.length) return nameOf(node.arguments[0]);
  if (called === "map" && node.arguments.length) {
    const each = node.arguments[0];
    return ts.isArrowFunction(each) && !ts.isBlock(each.body) ? nameOf(each.body) : "";
  }
  if (SAME_VALUE.has(called) && ts.isPropertyAccessExpression(node.expression)) {
    const on = nameOf(node.expression.expression);
    return on === "Object" || on === "Array" ? nameOf(node.arguments[0]) : on;
  }
  return called.replace(/^(?:get|resolve|to|read)(?=[A-Z])/, "");
}

/** Where `name` is declared as seen from `node`: a const's initializer, or the function or block that has it. */
function declared(node, name) {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionLike(at) && at.parameters.some((p) => new RegExp(`\\b${name}\\b`).test(p.name.getText()))) return { at };
    if (!ts.isBlock(at) && !ts.isSourceFile(at)) continue;
    for (const s of at.statements) {
      if (!ts.isVariableStatement(s)) continue;
      const own = s.declarationList.declarations.find((d) => new RegExp(`\\b${name}\\b`).test(d.name.getText()));
      if (own) return { at, to: ts.isIdentifier(own.name) && s.declarationList.flags & ts.NodeFlags.Const ? own.initializer : undefined };
    }
  }
  return {};
}
const setTo = (node) => declared(node, node.text).to;

/** Whether the text `to` can stand in place of the const `node`: made of names only, each the same one in both places. */
function standsIn(node, to) {
  let fits = ts.isTemplateExpression(to) || ts.isConditionalExpression(to) || ts.isStringLiteralLike(to);
  const look = (n) => {
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) fits &&= declared(node, n.text).at === declared(to, n.text).at;
    else if (ts.isCallExpression(n)) fits &&= SAFE.has(ownName(n.expression));
    else if (ts.isAwaitExpression(n) || ts.isFunctionLike(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken)) fits = false;
    ts.forEachChild(n, look);
  };
  look(to);
  return fits && !to.getText().includes("\n");
}

/** Whether `node` is an error's text: `errMsg(err)`, `err.message`, `result.error`, or a const set to one. */
function isErrorText(node, depth = 0) {
  node = bare(node);
  if (ts.isConditionalExpression(node)) return isErrorText(node.whenTrue, depth) && isErrorText(node.whenFalse, depth);
  if (ts.isPropertyAccessExpression(node)) return /^(?:error|errorMessage|stack)$/.test(node.name.text) || (node.name.text === "message" && ERROR_NAME.test(ownName(bare(node.expression)) ?? ""));
  if (ts.isIdentifier(node)) {
    const from = depth < 3 ? setTo(node) : undefined;
    return from ? isErrorText(from, depth + 1) : ERROR_NAME.test(node.text) || /^(?:errMsg|errorMessage|errorText)$/.test(node.text);
  }
  if (!ts.isCallExpression(node)) return false;
  const called = ownName(node.expression) ?? "";
  if (ERROR_TEXT.has(called)) return true;
  if (SAME_ARGUMENT.has(called) && node.arguments.length) return isErrorText(node.arguments[0], depth);
  return /^(?:slice|substring|trim|replace)$/.test(called) && ts.isPropertyAccessExpression(node.expression) && isErrorText(node.expression.expression, depth);
}

const isIdName = (name) => (ID_NAME.test(name) || ID_OWNED_NAME.test(name) || CONSTANT.test(name)) && !NOT_ID.test(name);

/** The code of `file` with its log calls' values printed by src/log-values.ts; `seen` gets what was done. */
export function printLogValues(code, file, seen = { calls: 0, values: [] }) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  // A package that is bundled as built is listed by its source.
  const where = path.relative(REPO, file).replace(/^(packages\/[^/]+)\/dist\/(.*)\.js$/, "$1/src/$2.ts");
  /** Whether `text` is listed for this file: word for word, or as the call of a key that ends in "(". */
  const listed = (list, text) => {
    const key = [`${where}: ${text}`, `${where}: ${/^[^(]*(?:\([^()]*\)[^(]*)?\(/.exec(text)?.[0]}`, `${where}: ${/^[^(]*\(/.exec(text)?.[0]}`].find((k) => list.has(k));
    if (key) seen.used?.add(key);
    return !!key;
  };
  const edits = [];
  const problems = [];
  const before = seen.calls;
  const put = (node, how) => {
    seen.values.push({ where, how, name: nameOf(node), text: node.getText(source).replace(/\s+/g, " ") });
    edits.push([node.getStart(source), `__log.${how}(`], [node.getEnd(), ")"]);
  };
  const stop = (node, why) => {
    const text = node.getText(source).replace(/\s+/g, " ");
    if (listed(ALLOWED, text)) return;
    problems.push(`${path.relative(REPO, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${why}: ${text.slice(0, 80)}`);
  };

  /** One value of a line. */
  function value(node) {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return value(node.expression);
    if (ts.isLiteralExpression(node) || ts.isPrefixUnaryExpression(node) || ts.isTypeOfExpression(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return;
    if (ts.isTemplateExpression(node)) return node.templateSpans.forEach((s) => value(s.expression));
    if (ts.isConditionalExpression(node)) return value(node.whenTrue), value(node.whenFalse);
    if (ts.isObjectLiteralExpression(node)) return fields(node);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      // `a && b` prints `a` only when it is empty.
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return value(node.right);
      if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(op)) return value(node.left), value(node.right);
      return;
    }
    if (ts.isIdentifier(node) && (node.text === "undefined" || handedOn(node, node.text))) return;
    if (listed(ALLOWED, node.getText(source))) return;
    // A const that holds a text of our own: that text, with its values printed.
    const text = ts.isIdentifier(node) ? setTo(node) : undefined;
    if (text && standsIn(node, text)) {
      const outer = edits.splice(0);
      value(text);
      const inner = edits.splice(0).map(([from, put, to]) => [from - text.getStart(source), put, to === undefined ? undefined : to - text.getStart(source)]);
      edits.push(...outer, [node.getStart(source), `(${apply(text.getText(source), inner)})`, node.getEnd()]);
      return;
    }
    if (isErrorText(node)) return inPlace(node, theError(node), "error");
    if (ts.isCallExpression(node)) {
      const called = ownName(node.expression) ?? "";
      const on = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : undefined;
      if (SAFE.has(called)) return;
      if (called === "String" && !on && node.arguments.length === 1) return value(node.arguments[0]);
      if (called === "stringify" && on?.getText(source) === "JSON" && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) return fields(node.arguments[0]);
      if (called === "stringify" && ts.isIdentifier(node.arguments[0] ?? node) && howFor(node) === "value") return put(node.arguments[0], "arg");
      if (called === "join" && on) return joined(node, on);
    }
    put(node, howFor(node));
  }
  const howFor = (node) => {
    const text = bare(node).getText(source);
    if (PATH.test(text) && where.startsWith("apps/")) return "path";
    return listed(ID_HERE, text) || isIdName(nameOf(node)) ? "id" : "value";
  };
  /** The error whose text `node` is, which says more than the text, or `node`. */
  function theError(node) {
    if (ts.isPropertyAccessExpression(node) && node.name.text !== "error" && ERROR_NAME.test(ownName(bare(node.expression)) ?? "")) return node.expression;
    if (!ts.isCallExpression(node)) return node;
    const called = ownName(node.expression);
    if (ERROR_TEXT.has(called)) return node.arguments[0] ?? node;
    if (SAME_ARGUMENT.has(called)) return theError(bare(node.arguments[0]));
    return ts.isPropertyAccessExpression(node.expression) ? theError(bare(node.expression.expression)) : node;
  }

  /** Prints `inner`, a part of `node`, in place of the whole. */
  function inPlace(node, inner, how) {
    edits.push([node.getStart(source), "", inner.getStart(source)]);
    put(inner, how);
    edits.push([inner.getEnd(), "", node.getEnd()]);
  }

  /** `list.join(", ")`: each item is a value. */
  function joined(node, list) {
    const items = bare(list);
    if (ts.isArrayLiteralExpression(items) && !items.elements.some(ts.isSpreadElement)) return items.elements.forEach(value);
    if (ts.isCallExpression(items) && ownName(items.expression) === "map" && ts.isArrowFunction(items.arguments[0]) && !ts.isBlock(items.arguments[0].body)) return value(items.arguments[0].body);
    if (nameOf(list) === "stack") return put(node, "error");
    inPlace(node, list, howFor(list));
  }

  function fields(node) {
    for (const p of node.properties) {
      if (ts.isPropertyAssignment(p)) value(p.initializer);
      else if (ts.isShorthandPropertyAssignment(p)) {
        if (listed(ALLOWED, p.name.text)) continue;
        const how = ERROR_NAME.test(p.name.text) ? "error" : howFor(p.name);
        seen.values.push({ where, how, name: p.name.text, text: p.name.text });
        edits.push([p.getStart(source), `${p.name.text}: __log.${how}(`], [p.getEnd(), ")"]);
      } else if (ts.isSpreadAssignment(p)) ts.isConditionalExpression(bare(p.expression)) ? value(p.expression) : put(p.expression, "arg");
      else stop(p, "a field of this form");
    }
  }

  /** The line itself: a text of our own with values in it, never one that was made elsewhere. */
  function line(node) {
    const text = bare(node);
    if (ts.isStringLiteralLike(text) || ts.isTemplateExpression(text)) return value(text);
    if (ts.isConditionalExpression(text)) return line(text.whenTrue), line(text.whenFalse);
    if (ts.isBinaryExpression(text) && text.operatorToken.kind === ts.SyntaxKind.PlusToken) return value(text);
    if (ts.isCallExpression(text) && ownName(text.expression) === "join" && ts.isArrayLiteralExpression(bare(text.expression.expression))) return joined(text, text.expression.expression);
    if (ts.isIdentifier(text) && handedOn(text, text.text)) return;
    if (ERROR_NAME.test(ownName(text) ?? "")) return put(text, "error");
    // An event's name: `Event.CACHE_HIT`.
    if (ts.isPropertyAccessExpression(text) && CONSTANT.test(text.name.text)) return put(text, "id");
    stop(node, "a line made elsewhere");
  }

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const levelCall = method && LEVEL.test(method);
      if (levelCall && !isLogger(callee.expression)) stop(node, "a logger under another name");
      else if (levelCall || (LOG_FUNCTION.test(ownName(callee) ?? "") && !(method && callee.expression.getText(source) === "Math"))) {
        seen.calls += 1;
        const [first, ...rest] = node.arguments;
        if (first) line(first);
        for (const a of rest) {
          if (ts.isSpreadElement(a)) ts.isIdentifier(a.expression) && handedOn(a, a.expression.text) ? undefined : stop(a, "values made elsewhere");
          else if (ts.isObjectLiteralExpression(bare(a))) fields(bare(a));
          else if (ts.isIdentifier(a) && !isErrorText(a)) handedOn(a, a.text) || put(a, "arg");
          else value(a);
        }
      }
    } else if (ts.isPropertyAccessExpression(node) && LEVEL.test(node.name.text) && isLogger(node.expression) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
      stop(node.parent, "a log function that is handed on");
    } else if (ts.isVariableDeclaration(node) && node.initializer && !ts.isFunctionLike(node.initializer) && isLogger(node.initializer) && !(ts.isIdentifier(node.name) && LOGGER_NAME.test(node.name.text))) {
      stop(node, "a logger under another name");
    } else if (ts.isImportSpecifier(node) && node.propertyName && /^(?:createLogger|logger)$/.test(node.propertyName.text) && node.name.text !== node.propertyName.text) {
      stop(node, "a logger under another name");
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (problems.length) throw new Error(`log calls the build can't check (scripts/log-values.mjs):\n${problems.join("\n")}`);
  if (seen.calls === before || !edits.length) return code;
  return withImport(apply(code, edits));
}

const IMPORT = `import * as __log from ${JSON.stringify(HELPERS)}; `;

/** `edits`: [at, text to put there, end of what it replaces]. At one place an end goes before a start. */
function apply(code, edits) {
  let out = "";
  let at = 0;
  const order = edits.map((e, i) => ({ from: e[0], text: e[1], to: e[2] ?? e[0], i })).sort((a, b) => a.from - b.from || a.i - b.i);
  for (const e of order) {
    if (e.from > at) (out += code.slice(at, e.from)), (at = e.from);
    out += e.text;
    at = Math.max(at, e.to);
  }
  return out + code.slice(at);
}

/** Puts the import on the first line, after a script's own. */
function withImport(out) {
  const start = /^#!.*/.exec(out)?.[0].length ?? 0;
  return `${out.slice(0, start)}${start ? "" : IMPORT}${out.slice(start).replace(start ? "\n" : "", start ? `\n${IMPORT}` : "")}`;
}

/** Our sources, and the packages of ours that are bundled as built. */
const isOurs = (file) =>
  file.startsWith(`${REPO}/`) && !file.includes("/node_modules/") && file !== HELPERS && (/(?<!\.(?:test|testkit))\.tsx?$/.test(file) || /^packages\/[^/]+\/dist\/.*\.js$/.test(path.relative(REPO, file)));
const mayLog = /\b(?:console|\w*[lL]og(?:ger|Err)?)\b/;

/** What is listed above by file, for the test that each still matches something. */
export const LISTED = [...ID_HERE, ...ALLOWED.keys()];

/** For esbuild; says how many calls each build changed. `expected`: a build without any fails. */
export function logValuesPlugin({ expected }) {
  return {
    name: "log-values",
    setup(build) {
      const seen = { calls: 0, values: [] };
      build.onLoad({ filter: /\.(?:tsx?|js)$/ }, ({ path: file }) => {
        if (!isOurs(file)) return;
        const code = readFileSync(file, "utf8");
        return mayLog.test(code) ? { contents: printLogValues(code, file, seen), loader: /[^.]*$/.exec(file)[0] } : undefined;
      });
      build.onEnd(() => {
        console.log(`log-values: ${seen.calls} log calls, ${seen.values.length} values`);
        return expected && !seen.calls ? { errors: [{ text: "log-values changed no log call" }] } : undefined;
      });
    },
  };
}
