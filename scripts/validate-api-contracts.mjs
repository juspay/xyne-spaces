#!/usr/bin/env node
// Every new backend API route is a typed route: its contract in @xyne/spec (contract/api/,
// contract/internal-api/) and its controller through controller(api.<route>, ...), which checks
// the request against the contract and opens nothing it does not mark. Legacy Express routes
// (router.get('/path', handler)) have no contract, so no new one may be added.
//
// There is no list of exceptions: every Express route was migrated or deleted, so any registration
// found fails. The backend checks the routes it really mounts at startup too
// (src/framework/legacyRoutes.ts, checkNoExpressRoutes).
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
// and fails when it finds any: write it as a typed route instead.
//
// It also checks where the login cookie goes. A browser sends the session JWT only on
// BROWSER_TOKEN_COOKIE_PATHS (services/accessTokenService.ts), so it fails when:
//   - one of those paths reaches claw-auth (/claw/api), which must never get the session JWT;
//   - a router or a websocket server is mounted on a path outside them: users would be signed out there;
//   - an internal route (/internal/..., outside them) logs in with `session`;
//   - code other than accessTokenService.ts sets or clears the cookie, on a path of its own.
//
// The script is owned in .github/CODEOWNERS. Runs in the backend prebuild (CI) and the pre-commit hook.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(REPO_ROOT, 'apps/backend/package.json'));
const ts = require('typescript');

const SRC = join(REPO_ROOT, 'apps/backend/src');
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

const COOKIE_FILE = join(SRC, 'services/accessTokenService.ts');
const INTERNAL_AUTH_FILE = join(REPO_ROOT, 'packages/spec/src/contract/internal-api/index.ts');
const CLAW_AUTH_PATH = '/claw/api';
const LOGIN_COOKIE = /workspaceTokenCookieName|WORKSPACE_TOKEN_COOKIE_PREFIX|xyne_ws_/;

const parse = (path) => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
/** Whether a cookie set on `cookiePath` is sent to `path` (RFC 6265 path matching). */
const covers = (cookiePath, path) => path === cookiePath || path.startsWith(cookiePath.endsWith('/') ? cookiePath : `${cookiePath}/`);

/** BROWSER_TOKEN_COOKIE_PATHS as written in accessTokenService.ts: an array of string literals. */
function loginCookiePaths() {
  let paths;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'BROWSER_TOKEN_COOKIE_PATHS') {
      const init = node.initializer;
      if (init && ts.isArrayLiteralExpression(init) && init.elements.every(ts.isStringLiteral)) paths = init.elements.map((e) => e.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(COOKIE_FILE));
  return paths;
}

/** Where `path` mounts something the login cookie does not reach, or handles that cookie itself. */
function loginCookieProblems(path, cookiePaths) {
  const text = readFileSync(path, 'utf8');
  if (!/\.use\(|Server\(|[cC]ookie\(/.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const at = (node) => `${relative(REPO_ROOT, path)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const problems = [];
  const checkPath = (node) => {
    if (node && ts.isStringLiteralLike(node) && node.text.startsWith('/') && !cookiePaths.some((p) => covers(p, node.text))) {
      problems.push(`${at(node)} serves ${node.text}, where a browser does not send the login cookie`);
    }
  };
  const visit = (node) => {
    const call = ts.isCallExpression(node) ? callOf(node) : undefined;
    if (call?.method === 'use') checkPath(node.arguments[0]);
    if ((call?.method === 'cookie' || call?.method === 'clearCookie') && path !== COOKIE_FILE && node.arguments[0] && LOGIN_COOKIE.test(node.arguments[0].getText(source))) {
      problems.push(`${at(node)} sets or clears the login cookie itself`);
    }
    // new Server(httpServer, { path }), new WebSocketServer({ path })
    if (ts.isNewExpression(node) && /(^|\.)(\w*SocketServer|\w*IOServer|Server)$/.test(node.expression.getText(source))) {
      for (const arg of node.arguments ?? []) {
        if (!ts.isObjectLiteralExpression(arg)) continue;
        for (const prop of arg.properties) if (ts.isPropertyAssignment(prop) && prop.name.getText(source) === 'path') checkPath(prop.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

/** The internal API's routes whose login is `session`. */
function internalSessionLogins() {
  const source = parse(INTERNAL_AUTH_FILE);
  const problems = [];
  const visit = (node) => {
    if (ts.isStringLiteral(node) && node.text === 'session') {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      problems.push(`${relative(REPO_ROOT, INTERNAL_AUTH_FILE)}:${line} logs in with \`session\` under /internal, where a browser does not send the login cookie`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

const files = sourceFiles(SRC).filter((path) => !EXCLUDED.test(relative(SRC, path)));
// Not deduplicated: a route registered twice is listed twice, so the startup check can match the
// mounted routes one for one.
const found = files.flatMap(routesOf).sort();

if (found.length > 0) {
  console.error('❌ API contracts: Express routes with no contract (there must be none):');
  for (const route of found) console.error(`    ${route}`);
  console.error('\n  Write each as a typed route instead: its contract in packages/spec/src/contract/api/<segment>/,');
  console.error('  its controller through controller(api.<route>, ...) in apps/backend/src/api/.');
  process.exit(1);
}

const cookiePaths = loginCookiePaths();
const cookieProblems = cookiePaths
  ? [
      ...cookiePaths
        .filter((p) => covers(p, CLAW_AUTH_PATH) || covers(CLAW_AUTH_PATH, p))
        .map((p) => `BROWSER_TOKEN_COOKIE_PATHS has ${p}, which sends the login cookie to claw-auth (${CLAW_AUTH_PATH})`),
      ...files.flatMap((path) => loginCookieProblems(path, cookiePaths)),
      ...internalSessionLogins(),
    ]
  : ['BROWSER_TOKEN_COOKIE_PATHS must be an array of string literals in apps/backend/src/services/accessTokenService.ts'];

if (cookieProblems.length > 0) {
  console.error('❌ Login cookie: it would not reach a path that needs it, or would reach one that must not get it:');
  for (const problem of cookieProblems) console.error(`    ${problem}`);
  console.error(`\n  Serve it under ${cookiePaths?.join(' or ') ?? '/api'}, or add its path to BROWSER_TOKEN_COOKIE_PATHS`);
  console.error('  in apps/backend/src/services/accessTokenService.ts. Set and clear the cookie only through that file.');
  process.exit(1);
}

console.log('✅ API contracts: no Express routes; every route is a typed route; the login cookie reaches each mount.');
