#!/usr/bin/env node
// Every new backend API route is a typed route: its contract in @xyne/spec (contract/api/,
// contract/internal-api/) and its controller through controller(api.<route>, ...), which checks
// the request against the contract and opens nothing it does not mark. Legacy Express routes
// (router.get('/path', handler)) have no contract, so no new one may be added.
//
// The routes that exist today are listed in apps/backend/src/framework/legacyRoutes.list.ts
// (LEGACY_ROUTES), one `<file> <METHOD> <path>` string per registration (a route registered twice
// is listed twice). The backend imports the list too: at startup it checks the routes it really
// mounted against it (src/framework/legacyRoutes.ts).
//
// This check reads every Express route registration in apps/backend/src:
//   - a .get/.post/.put/.patch/.delete/.all/.options/.head call (also as x['get'](...)) with a
//     path and a handler, on a router: a variable made by Router() / express.Router() / express(),
//     a variable or parameter typed Router / Express / Application, one named router, app, r or
//     *Router (also as this.<name>), or a chain on one (`Router().get(...)`,
//     `router.route('/x').get(handler)`, whose path is the .route() argument);
//   - the same call on any receiver when its handler is written inline with (req, res, ...);
//   - a .use(path, ..., handler) whose last handler (an inline function, or a function of the same
//     file) never passes the request on: it has no `next` parameter, or never uses it. It answers
//     like a route, listed as `USE <path>`. Middleware, which calls `next`, is not a route.
// Literal paths start with `/`; any other path (a template, a constant) is listed by its source text.
// and fails when:
//   - a route is not in the list: write it as a typed route instead;
//   - a listed route no longer exists (migrated or deleted): remove its line, so the list only
//     shrinks. When it is empty, delete it and this check bans Express routes outright.
//
// `--write` rewrites the list from the code (for the owners, when they agree to a change).
// The list and this script are owned in .github/CODEOWNERS. Runs in the backend prebuild (CI)
// and the pre-commit hook.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(REPO_ROOT, 'apps/backend/package.json'));
const ts = require('typescript');

const SRC = join(REPO_ROOT, 'apps/backend/src');
const LIST = join(REPO_ROOT, 'apps/backend/src/framework/legacyRoutes.list.ts');
// The private overlay's own legacy routes; empty in the public repo (see the file).
const PRIVATE_LIST = join(REPO_ROOT, 'apps/backend/src/framework/legacyRoutes.private.ts');
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']);
const EXCLUDED = /(^|\/)(node_modules|dist|__tests__|test)\/|\.(test|spec)\.ts$/;

/** The usual names of a router or app: router, app, r, *Router. */
const isRouterName = (name) => name === 'router' || name === 'app' || name === 'r' || name.endsWith('Router');
/** A type annotation naming an Express router or app. */
const ROUTER_TYPE = /\b(Router|IRouter|Express|Application)\b/;
const isRouterFactory = (text) => text === 'Router' || text === 'express.Router' || text === 'express';

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(entry) && !/\.d\.ts$/.test(entry) ? [path] : [];
  });
}

/**
 * What `file` declares: the names of its routers (variables made by Router(), express.Router() or
 * express(), and variables or parameters typed Router / Express / Application) and of its
 * functions (function declarations, and variables holding an arrow or function expression).
 */
function declarations(source) {
  const routers = new Set();
  const functions = new Map();
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      const init = node.initializer;
      if (init && ts.isCallExpression(init) && isRouterFactory(init.expression.getText(source))) routers.add(node.name.text);
      if (node.type && ROUTER_TYPE.test(node.type.getText(source))) routers.add(node.name.text);
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) functions.set(node.name.text, init);
    }
    if (ts.isFunctionDeclaration(node) && node.name && node.body) functions.set(node.name.text, node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { routers, functions };
}

/** The method name of a call: `x.get(...)` and `x['get'](...)`, with the expression it is called on. */
function callOf(node) {
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee)) return { method: callee.name.text, receiver: callee.expression };
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    return { method: callee.argumentExpression.text, receiver: callee.expression };
  }
  return undefined;
}

const isInlineFunction = (node) => node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/**
 * Whether a handler `(req, res, next)` can never pass the request on, so it answers it like a route:
 * it declares no third parameter, or never mentions it in its body (and does not reach it through
 * `arguments`). Middleware calls `next` on some path; this reads the body, so how the code is
 * compiled or what the function is named does not matter.
 */
function neverPassesOn(fn) {
  const next = fn.parameters[2];
  if (!next) return !mentions(fn.body, (n) => ts.isIdentifier(n) && n.text === 'arguments');
  if (!ts.isIdentifier(next.name)) return false; // destructured: assume it passes on
  const name = next.name.text;
  return !mentions(fn.body, (n) => (ts.isIdentifier(n) && n.text === name) || (ts.isIdentifier(n) && n.text === 'arguments'));
}

function mentions(node, test) {
  if (!node) return false;
  if (test(node)) return true;
  return ts.forEachChild(node, (child) => mentions(child, test) || undefined) ?? false;
}

function routesOf(path) {
  const text = readFileSync(path, 'utf8');
  if (!/\b(get|post|put|patch|delete|all|options|head|use|route)\b/.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const { routers, functions } = declarations(source);
  const file = relative(REPO_ROOT, path);
  const routes = [];
  // The router a call is made on: `router.get(...)`, `this.app.get(...)` (a router held on an
  // object), or a chain on either or on a new one (`Router().post(...).get(...)`,
  // `router.route('/x').get(...)`, whose path is the .route() argument).
  const routerOf = (receiver) => {
    let routePath;
    for (let call = ts.isCallExpression(receiver) ? callOf(receiver) : undefined; call; ) {
      if (!METHODS.has(call.method) && call.method !== 'use' && call.method !== 'route') break;
      if (call.method === 'route' && routePath === undefined) routePath = receiver.arguments[0];
      receiver = call.receiver;
      call = ts.isCallExpression(receiver) ? callOf(receiver) : undefined;
    }
    let name;
    if (ts.isCallExpression(receiver) && isRouterFactory(receiver.expression.getText(source))) name = 'Router()';
    else if (ts.isIdentifier(receiver)) name = receiver.text;
    else if (ts.isPropertyAccessExpression(receiver) && receiver.expression.kind === ts.SyntaxKind.ThisKeyword) name = receiver.name.text;
    const known = name !== undefined && (name === 'Router()' || routers.has(name) || isRouterName(name));
    return { known, routePath };
  };
  // The path: a literal as written, anything else (a template, a constant) by its source text,
  // so a route with a computed path is listed too. A literal must start with `/`.
  const pathOf = (node) => {
    if (!node) return undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text.startsWith('/') ? node.text : undefined;
    return node.getText(source).replace(/\s+/g, ' ');
  };
  const visit = (node) => {
    const call = ts.isCallExpression(node) ? callOf(node) : undefined;
    if (call && (METHODS.has(call.method) || call.method === 'use')) {
      const { known, routePath } = routerOf(call.receiver);
      const args = node.arguments;
      const last = args[args.length - 1];
      const onRoute = routePath !== undefined && call.method !== 'use';
      const path = onRoute ? pathOf(routePath) : pathOf(args[0]);
      const handlers = onRoute ? args.length >= 1 : args.length >= 2;
      // A handler written inline with (req, res, ...): a route whatever its receiver is called.
      const inlineHandler = isInlineFunction(last) && last.parameters.length >= 2;
      if (path !== undefined && handlers) {
        if (call.method === 'use') {
          // A function mounted on a path (`app.use('/api/v1', (req, res) => ...)`, or a function of
          // this file) answers requests like a route, with no contract: listed as `USE <path>`.
          const fn = isInlineFunction(last) ? last : ts.isIdentifier(last) ? functions.get(last.text) : undefined;
          if ((known || inlineHandler) && fn && neverPassesOn(fn)) {
            routes.push(`${file} USE ${path}`);
          }
        } else if (known || inlineHandler) {
          routes.push(`${file} ${call.method.toUpperCase()} ${path}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return routes;
}

// Not deduplicated: a route registered twice is listed twice, so the startup check can match the
// mounted routes one for one.
const found = sourceFiles(SRC).filter((path) => !EXCLUDED.test(relative(SRC, path))).flatMap(routesOf).sort();

const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const unquote = (text) => text.slice(1, -1).replace(/\\(.)/g, '$1');

if (process.argv.includes('--write')) {
  const privateRoutes = new Map();
  for (const route of (existsSync(PRIVATE_LIST) ? readFileSync(PRIVATE_LIST, 'utf8').split('\n') : []).map((line) => line.trim()).filter((line) => line.startsWith("'"))) {
    const key = unquote(route.replace(/,$/, ''));
    privateRoutes.set(key, (privateRoutes.get(key) ?? 0) + 1);
  }
  // The private overlay's routes are kept in its own file, never written to the public list.
  const publicFound = found.filter((route) => {
    const n = privateRoutes.get(route) ?? 0;
    if (n > 0) privateRoutes.set(route, n - 1);
    return n === 0;
  });
  const lines = [
    '// Legacy Express routes: no contract in @xyne/spec. This list only shrinks: a new route is a typed',
    '// route (its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...)).',
    '// Migrated or deleted a route? Remove its line. Written by scripts/validate-api-contracts.mjs --write;',
    '// checked at commit and in CI (that script) and at startup (legacyRoutes.ts). Owned in .github/CODEOWNERS.',
    'export const LEGACY_ROUTES: readonly string[] = [',
    ...publicFound.map((route) => `  ${quote(route)},`),
    '];',
  ];
  writeFileSync(LIST, `${lines.join('\n')}\n`);
  console.log(`wrote ${publicFound.length} routes to ${relative(REPO_ROOT, LIST)}`);
  process.exit(0);
}

const readList = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line.startsWith("'")).map((line) => unquote(line.replace(/,$/, '')))
    : [];
const privateListed = readList(PRIVATE_LIST);
const listed = [...readList(LIST), ...privateListed];
/** `a` minus `b`, counting repeats: what `a` has more of. */
function minus(a, b) {
  const left = new Map();
  for (const route of b) left.set(route, (left.get(route) ?? 0) + 1);
  return a.filter((route) => {
    const n = left.get(route) ?? 0;
    if (n > 0) left.set(route, n - 1);
    return n === 0;
  });
}
const added = minus(found, listed);
const gone = minus(listed, found);

if (added.length > 0 || gone.length > 0) {
  console.error(`❌ API contracts: Express routes do not match ${relative(REPO_ROOT, LIST)}`);
  if (added.length > 0) {
    console.error('\n  New Express routes (no contract):');
    for (const route of added) console.error(`    ${route}`);
    console.error('\n  Write each as a typed route instead: its contract in packages/spec/src/contract/api/<segment>/,');
    console.error('  its controller through controller(api.<route>, ...) in apps/backend/src/api/.');
  }
  if (gone.length > 0) {
    console.error('\n  Listed routes that no longer exist (migrated or deleted): remove their lines from the list:');
    for (const route of gone) console.error(`    ${route}`);
  }
  process.exit(1);
}

console.log(`✅ API contracts: no new Express routes (${found.length} legacy routes left to migrate).`);
