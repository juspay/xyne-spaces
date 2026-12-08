#!/usr/bin/env node
// Every new backend API route is a typed route: its contract in @xyne/spec (contract/api/,
// contract/internal-api/) and its controller through controller(api.<route>, ...), which checks
// the request against the contract and opens nothing it does not mark. Legacy Express routes
// (router.get('/path', handler)) have no contract, so no new one may be added.
//
// The routes that exist today are listed in apps/backend/src/framework/legacyRoutes.list.ts
// (LEGACY_ROUTES), one `<file> <METHOD> <path>` string each. The backend imports the list too:
// at startup it checks the routes it really mounted against it (src/framework/legacyRoutes.ts). This check reads every Express route registration in apps/backend/src
// (a .get/.post/.put/.patch/.delete/.all call with a path, on a router: a variable made by
// Router() / express.Router() / express(), or one named router, app, *Router, also as this.<name>;
// and a .use(path, ..., <inline function>), which answers like a route: `USE <path>`)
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
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const ROUTER_NAME = /^(router|app|r|[A-Za-z0-9_$]*Router)$/;
const EXCLUDED = /(^|\/)(node_modules|dist|__tests__|test)\/|\.(test|spec)\.ts$/;

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(entry) && !/\.d\.ts$/.test(entry) ? [path] : [];
  });
}

/** The variables of `file` made by Router(), express.Router() or express(). */
function routerVariables(source) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const callee = node.initializer.expression.getText(source);
      if (/^(express\.)?Router$|^express$/.test(callee)) names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function routesOf(path) {
  const text = readFileSync(path, 'utf8');
  if (!/\.(get|post|put|patch|delete|all|use)\s*\(/.test(text)) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const routers = routerVariables(source);
  const file = relative(REPO_ROOT, path);
  const routes = [];
  // The router a call is made on: `router.get(...)`, `this.app.get(...)` (a router held on an
  // object), or a chain on either or on a new one (`Router().post(...).get(...)`).
  const routerOf = (receiver) => {
    while (
      ts.isCallExpression(receiver) &&
      ts.isPropertyAccessExpression(receiver.expression) &&
      (METHODS.has(receiver.expression.name.text) || ['use', 'route'].includes(receiver.expression.name.text))
    ) {
      receiver = receiver.expression.expression;
    }
    if (ts.isCallExpression(receiver) && /^(express\.)?Router$|^express$/.test(receiver.expression.getText(source))) return 'Router()';
    if (ts.isIdentifier(receiver)) return receiver.text;
    if (ts.isPropertyAccessExpression(receiver) && receiver.expression.kind === ts.SyntaxKind.ThisKeyword) return receiver.name.text;
    return undefined;
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const first = node.arguments[0];
      const receiverName = routerOf(node.expression.expression);
      // The path: a literal as written, anything else (a template, a constant) by its source text,
      // so a route with a computed path is listed too.
      const literal = first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first));
      const path = !first ? undefined : literal ? first.text : first.getText(source).replace(/\s+/g, ' ');
      // An inline function mounted on a path (`app.use('/api/v1', (req, res) => ...)`) answers
      // requests like a route, with no contract: listed as `USE <path>`.
      const last = node.arguments[node.arguments.length - 1];
      if (
        method === 'use' &&
        receiverName !== undefined &&
        (receiverName === 'Router()' || routers.has(receiverName) || ROUTER_NAME.test(receiverName)) &&
        path !== undefined &&
        (!literal || path.startsWith('/')) &&
        node.arguments.length >= 2 &&
        (ts.isArrowFunction(last) || ts.isFunctionExpression(last))
      ) {
        routes.push(`${file} USE ${path}`);
      }
      if (
        METHODS.has(method) &&
        receiverName !== undefined &&
        (receiverName === 'Router()' || routers.has(receiverName) || ROUTER_NAME.test(receiverName)) &&
        path !== undefined &&
        (!literal || path.startsWith('/')) &&
        node.arguments.length >= 2
      ) {
        routes.push(`${file} ${method.toUpperCase()} ${path}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return routes;
}

const found = [...new Set(sourceFiles(SRC).filter((path) => !EXCLUDED.test(relative(SRC, path))).flatMap(routesOf))].sort();

const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const unquote = (text) => text.slice(1, -1).replace(/\\(.)/g, '$1');

if (process.argv.includes('--write')) {
  const lines = [
    '// Legacy Express routes: no contract in @xyne/spec. This list only shrinks: a new route is a typed',
    '// route (its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...)).',
    '// Migrated or deleted a route? Remove its line. Written by scripts/validate-api-contracts.mjs --write;',
    '// checked at commit and in CI (that script) and at startup (legacyRoutes.ts). Owned in .github/CODEOWNERS.',
    'export const LEGACY_ROUTES: readonly string[] = [',
    ...found.map((route) => `  ${quote(route)},`),
    '];',
  ];
  writeFileSync(LIST, `${lines.join('\n')}\n`);
  console.log(`wrote ${found.length} routes to ${relative(REPO_ROOT, LIST)}`);
  process.exit(0);
}

const listed = existsSync(LIST)
  ? readFileSync(LIST, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line.startsWith("'")).map((line) => unquote(line.replace(/,$/, '')))
  : [];
const listedSet = new Set(listed);
const foundSet = new Set(found);
const added = found.filter((route) => !listedSet.has(route));
const gone = listed.filter((route) => !foundSet.has(route));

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
