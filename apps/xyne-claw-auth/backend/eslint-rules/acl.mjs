/**
 * ACL lint rules (src/acl): every route has a guard, and nothing goes around the ACL. Where a file
 * has to, eslint.config.mjs turns that one rule off for it, with the reason; a new file on one of
 * those lists needs review.
 *
 * The coverage test (src/acl/coverage.test.ts) checks the mounted routes; route-needs-guard checks
 * every route call in every file, as it is written. A route is recognised by its shape, not by what its router is called: `<anything>.<verb>(path,
 * ...handlers)` with a verb Express routes (every HTTP method Node knows, as the `methods` package
 * Express uses lists them, and `all`), a path first and at least one handler after it.
 */
import { METHODS } from "node:http";
import { ruledTables } from "./ruled-tables.mjs";

/** Express's route verbs: Node's HTTP methods, lowercased (the `methods` package), plus `all`. */
export const ROUTE_METHODS = new Set([...METHODS.map((m) => m.toLowerCase()), "all"]);

function isGuardCall(node) {
  return node?.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "guard";
}

function startsWithSlash(node) {
  if (node.type === "Literal") return typeof node.value === "string" && node.value.startsWith("/");
  if (node.type === "TemplateLiteral") {
    const head = node.quasis[0]?.value.cooked ?? "";
    // `${BASE}/x`: a path built on a path variable.
    return head.startsWith("/") || (head === "" && node.expressions.length > 0);
  }
  return false;
}

const WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ChainExpression"]);

/** The expression inside `… as T`, `… satisfies T`, `…!` and `(a?.b)`. */
function unwrap(node) {
  let inner = node;
  while (inner && WRAPPERS.has(inner.type)) inner = inner.expression;
  return inner;
}

/** The value a `const` identifier is initialised with, when it is one in scope. */
function constInit(context, node) {
  let scope = context.sourceCode.getScope(node);
  while (scope) {
    const variable = scope.set.get(node.name);
    if (variable) {
      const def = variable.defs[0];
      return unwrap(def?.type === "Variable" && def.parent?.kind === "const" ? def.node.init : undefined);
    }
    scope = scope.upper;
  }
  return undefined;
}

/**
 * A route path: a string or template starting with "/", or a template on a path variable; a const
 * initialised with one (`const BASE = "/x"`), or a member of a const object holding one
 * (`PATHS.agents`). An identifier or member that is anything else (a key, an id) is not a path.
 */
function isRoutePath(context, node) {
  if (!node) return false;
  if (startsWithSlash(node)) return true;
  if (node.type === "Identifier") {
    const init = constInit(context, node);
    return !!init && startsWithSlash(init);
  }
  if (node.type !== "MemberExpression" || node.computed || node.object.type !== "Identifier") return false;
  const init = constInit(context, node.object);
  if (init?.type !== "ObjectExpression") return false;
  const prop = init.properties.find((p) => p.type === "Property" && !p.computed && (p.key.name ?? p.key.value) === node.property.name);
  return !!prop && startsWithSlash(prop.value);
}

function isInlineFunction(node) {
  return node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression";
}

/** The handlers before the last one, arrays flattened: where a route's guard must be. */
function leadingHandlers(args) {
  return args.slice(1, -1).flatMap((arg) => (arg.type === "ArrayExpression" ? arg.elements : [arg]));
}

/** `file#router` exemptions (rule options) for the current file: routers that are not mounted. */
function exemptRouters(context) {
  const file = context.filename.replaceAll("\\", "/");
  const names = new Set();
  for (const entry of context.options[0]?.unmountedRouters ?? []) {
    const [path, router] = entry.split("#");
    if (file.endsWith(`/${path}`)) names.add(router);
  }
  return names;
}

/** Who the caller is, their org and their role, as the auth gate sets them (middleware/require-auth.ts). */
const IDENTITY_HEADERS = new Set(["x-user-id", "x-spaces-user-id", "x-org-id", "x-user-role", "x-spaces-workspace-id", "x-spaces-org-member-id"]);
/** The Prisma client's raw query methods, tagged, "Unsafe" and "Typed". */
const RAW_SQL = /^\$(query|execute)Raw(Unsafe|Typed)?$/;

/** What limits a raw read of a ruled table: rawScope() for its model, or the metrics' own filters. */
const RUN_FILTER = /\b(windowPredicate|statsWindowPredicate|sessionFilter|filteredSource)\(/;
/** A stats row may also be joined to its run (`r` or `x` in the metrics SQL), which has the filter. */
const RUN_STATS_FILTER = new RegExp(`${RUN_FILTER.source}|"runId" = [rx]\\.id\\b`);
const METRICS_FILTERS = {
  agent_runs: RUN_FILTER,
  agent_run_stats: RUN_STATS_FILTER,
  agent_run_tool_stats: RUN_STATS_FILTER,
  memory_recall_hits: /\brecallScope\(/,
  llm_call_usage: /\b(filterSql|usageScope)\(/,
};

function hasFilter(source, table, model) {
  return new RegExp(`\\brawScope\\(\\s*["']${model}["']`).test(source) || !!METRICS_FILTERS[table]?.test(source);
}

/** A string the source spells out: a literal, a template with no `${}`, or a const holding one. */
function staticString(context, node) {
  const value = unwrap(node?.type === "Identifier" ? constInit(context, node) : node);
  if (value?.type === "Literal" && typeof value.value === "string") return value.value;
  return value?.type === "TemplateLiteral" && !value.expressions.length ? value.quasis[0].value.cooked : undefined;
}

function propertyName(node) {
  if (node?.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  return typeof node.property.value === "string" ? node.property.value : undefined;
}

/** `<x>.headers["x-user-id"]`, or another identity header, however it is cast. */
function isIdentityHeader(context, target) {
  const node = unwrap(target);
  if (node?.type !== "MemberExpression" || propertyName(unwrap(node.object)) !== "headers") return false;
  return IDENTITY_HEADERS.has(node.computed ? staticString(context, node.property) : node.property.name);
}

/** `req.headers` itself. */
function isRequestHeaders(target) {
  const node = unwrap(target);
  return propertyName(node) === "headers" && ["req", "request"].includes(node.object.name);
}

/** What takes SQL text: `Prisma.sql`, `Prisma.raw`, and the client's raw queries. */
function isSqlCall(callee) {
  const name = propertyName(callee);
  return RAW_SQL.test(name ?? "") || (callee.object?.name === "Prisma" && (name === "sql" || name === "raw"));
}

/** Refuses SQL naming a ruled table without that table's filter beside it. It checks the filter is there, not that it is right. */
function checkScope(context, arg) {
  const node = unwrap(arg.type === "Identifier" ? constInit(context, arg) : arg);
  if (!node) return;
  const source = context.sourceCode.getText(node);
  const sql = node.type === "TemplateLiteral" ? node.quasis.map((q) => q.value.raw).join(" ? ") : source;
  const words = new Set(sql.toLowerCase().match(/\w+/g));
  for (const [table, model] of ruledTables()) {
    if (words.has(table) && !hasFilter(source, table, model)) context.report({ node: arg, messageId: "refused", data: { table, model } });
  }
}

/** `import { <name> } from …`, under any local name; not a type import. */
function importsValue(node, name) {
  return (node.imported.name ?? node.imported.value) === name && node.importKind !== "type" && node.parent.importKind !== "type";
}

const rule = (description, message, create) => ({
  meta: { type: "problem", docs: { description }, messages: { refused: message }, schema: [] },
  create,
});

export default {
  rules: {
    "no-prisma-client": rule(
      "only src/db.ts makes a Prisma client",
      "A new PrismaClient has no database rules: use the client from db.ts",
      (context) => ({
        NewExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "PrismaClient") context.report({ node, messageId: "refused" });
        },
        ImportSpecifier(node) {
          if (importsValue(node, "PrismaClient")) context.report({ node, messageId: "refused" });
        },
        MemberExpression(node) {
          if (propertyName(node) === "PrismaClient") context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "no-raw-sql": rule(
      "raw SQL only in the files listed for it",
      "Raw SQL skips the database rules: use the query builder. If it has no query-builder form, listing the file in eslint.config.mjs needs review",
      (context) => ({
        MemberExpression(node) {
          if (RAW_SQL.test(propertyName(node) ?? "")) context.report({ node, messageId: "refused" });
        },
        // lib/metrics-sql.ts runs whatever SQL it is given
        CallExpression(node) {
          if (node.callee.name === "runAnalytics" || propertyName(node.callee) === "runAnalytics") context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "raw-sql-needs-scope": rule(
      "raw SQL on a table with a rule carries the ACL filter",
      "This SQL names \"{{table}}\", which has a database rule that raw SQL skips: put rawScope(\"{{model}}\") (acl/raw-scope.ts) in the same query",
      (context) => ({
        // Prisma.sql`…`, and the client's tagged raw queries
        TaggedTemplateExpression(node) {
          if (isSqlCall(node.tag)) checkScope(context, node.quasi);
        },
        // Prisma.raw("…"), and the client's "Unsafe" raw queries
        CallExpression(node) {
          const [sql] = node.arguments;
          if (isSqlCall(node.callee) && sql) checkScope(context, sql);
        },
      }),
    ),
    "no-identity-header-write": rule(
      "only the auth gate sets who the caller is",
      "Only the auth gate (middleware/require-auth.ts) sets or clears the caller's identity headers",
      (context) => ({
        CallExpression(node) {
          if (context.sourceCode.getText(node.callee) === "Object.assign" && isRequestHeaders(node.arguments[0])) context.report({ node, messageId: "refused" });
        },
        AssignmentExpression(node) {
          if (isIdentityHeader(context, node.left) || isRequestHeaders(node.left)) context.report({ node, messageId: "refused" });
        },
        UnaryExpression(node) {
          if (node.operator === "delete" && isIdentityHeader(context, node.argument)) context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "no-service-principal": rule(
      "a service principal (rows across people) only in the files listed for it",
      "A service principal reads across people: act as the person (runAs their principal). Listing the file in eslint.config.mjs needs review",
      (context) => ({
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "servicePrincipal") context.report({ node, messageId: "refused" });
        },
        ImportSpecifier(node) {
          if (importsValue(node, "servicePrincipal")) context.report({ node, messageId: "refused" });
        },
        MemberExpression(node) {
          if (propertyName(node) === "servicePrincipal") context.report({ node, messageId: "refused" });
        },
        // `{ kind: "service", name }`: a principal has a name, so another object's `kind` isn't one
        ObjectExpression(node) {
          const prop = (key) => node.properties.find((p) => p.type === "Property" && !p.computed && (p.key.name ?? p.key.value) === key);
          const named = prop("name") || node.properties.some((p) => p.type === "SpreadElement");
          if (named && staticString(context, prop("kind")?.value) === "service") context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "route-needs-guard": {
      meta: {
        type: "problem",
        docs: { description: "every route declares who may call it (acl/guard.ts)" },
        messages: {
          missing: "Every route declares who may call it: add guard({ who: [...] }) before its handler (acl/guard.ts)",
          routeChain: "Register each method on the router (router.get(path, guard(...), handler)), not through .route(path)",
          inlineUse: "A path mounted with .use() takes a router or middleware, not an inline handler: make it a route with a guard",
        },
        schema: [
          {
            type: "object",
            properties: { unmountedRouters: { type: "array", items: { type: "string" } } },
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const exempt = exemptRouters(context);
        return {
          "CallExpression:exit"(node) {
            const callee = node.callee;
            if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") return;
            if (callee.object.type === "Identifier" && exempt.has(callee.object.name)) return;
            const verb = callee.property.name;
            const [path] = node.arguments;
            if (!isRoutePath(context, path)) return;
            if (verb === "route") {
              context.report({ node, messageId: "routeChain" });
              return;
            }
            if (verb === "use") {
              if (node.arguments.slice(1).some(isInlineFunction)) context.report({ node, messageId: "inlineUse" });
              return;
            }
            // `app.get("setting")` reads an Express setting: a route has a path and a handler.
            if (!ROUTE_METHODS.has(verb) || node.arguments.length < 2) return;
            if (!leadingHandlers(node.arguments).some(isGuardCall)) context.report({ node, messageId: "missing" });
          },
        };
      },
    },
  },
};
