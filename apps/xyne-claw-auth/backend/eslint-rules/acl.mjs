/**
 * ACL lint rules (src/acl). The coverage test (src/acl/coverage.test.ts) checks the mounted
 * routes; these rules check every route call in every file, as it is written.
 *
 * A route is recognised by its shape, not by what its router is called: `<anything>.<verb>(path,
 * ...handlers)` with a verb Express routes (every HTTP method Node knows, as the `methods` package
 * Express uses lists them, and `all`), a path first and at least one handler after it.
 */
import { METHODS } from "node:http";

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

/** The value a `const` identifier is initialised with, when it is one in scope. */
function constInit(context, node) {
  let scope = context.sourceCode.getScope(node);
  while (scope) {
    const variable = scope.set.get(node.name);
    if (variable) {
      const def = variable.defs[0];
      let init = def?.type === "Variable" && def.parent?.kind === "const" ? def.node.init : undefined;
      // `{ … } as const`, `… satisfies T`
      while (init?.type === "TSAsExpression" || init?.type === "TSSatisfiesExpression") init = init.expression;
      return init;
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

export default {
  rules: {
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
