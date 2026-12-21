/**
 * The route contract's check (acl/guard.ts): every route claw-auth mounts has a `guard()`, except
 * the ones still listed in acl/unguarded.json, a list that may only shrink. A new route without a
 * guard fails here, and so does a listed route that got one but is still on the list.
 *
 * Every route claw-auth mounts, read from the source (not by importing the app, which would open
 * connections): http/routes.ts's `app.use(prefix, …, router)` calls, followed into each router's
 * file and the routers it `.use`s, under any alias (`const router = appsRouter`) and into the
 * factory that built it (`const { router } = createMcpOAuthProvider(…)`). A path that isn't a
 * literal is listed as `<expr>`. For each route: whether its handlers include a `guard()` call.
 * Commented-out mounts aren't in the syntax tree, so unmounted routers are not listed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface RouteEntry {
  method: string;
  path: string;
  file: string;
  line: number;
  guarded: boolean;
}

const METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);

interface Parsed {
  sf: ts.SourceFile;
  /** Local identifier → the module path it was imported from (resolved .ts), and its exported name. */
  imports: Map<string, { file: string; name: string }>;
  /** Exported name → local identifier. */
  exports: Map<string, string>;
}

const cache = new Map<string, Parsed>();

function resolveImport(from: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = path.resolve(path.dirname(from), spec).replace(/\.js$/, "");
  for (const candidate of [`${base}.ts`, path.join(base, "index.ts")]) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      /* next */
    }
  }
  return undefined;
}

function parse(file: string): Parsed {
  const hit = cache.get(file);
  if (hit) return hit;
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const imports = new Map<string, { file: string; name: string }>();
  const exports = new Map<string, string>();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const target = resolveImport(file, st.moduleSpecifier.text);
      const clause = st.importClause;
      if (!target || !clause) continue;
      if (clause.name) imports.set(clause.name.text, { file: target, name: "default" });
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) imports.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
      }
    }
    if (ts.isVariableStatement(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        exports.set(d.name.text, d.initializer && ts.isIdentifier(d.initializer) ? d.initializer.text : d.name.text);
      }
    }
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.moduleSpecifier) {
      for (const el of st.exportClause.elements) exports.set(el.name.text, (el.propertyName ?? el.name).text);
    }
    if (ts.isExportAssignment(st) && ts.isIdentifier(st.expression)) exports.set("default", st.expression.text);
  }
  const parsed = { sf, imports, exports };
  cache.set(file, parsed);
  return parsed;
}

/** A path argument as text: a literal as is, a template with its substitutions as `{expr}`, anything else as `<expr>`. */
function pathText(node: ts.Expression): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    // `${BASE}/agents` → "/agents" (the base is the same for every mount).
    return node.head.text + node.templateSpans
      .map((s, i) => (i === 0 && !node.head.text ? "" : `{${s.expression.getText()}}`) + s.literal.text)
      .join("");
  }
  return `<${node.getText()}>`;
}

/** A `.use` prefix: only a literal (or template) argument is one; a router or middleware isn't. */
function prefixOf(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node) ? pathText(node) : undefined;
}

function isGuardCall(node: ts.Expression): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "guard";
}

function visit(node: ts.Node, fn: (call: ts.CallExpression) => void): void {
  if (ts.isCallExpression(node)) fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

function visitDecls(node: ts.Node, fn: (d: ts.VariableDeclaration) => void): void {
  if (ts.isVariableDeclaration(node)) fn(node);
  ts.forEachChild(node, (child) => visitDecls(child, fn));
}

/**
 * The names a router goes by inside `scope`: itself and every `const a = b` alias of it, either
 * way (`const router = appsRouter`, `export const googleOAuthRouter = router`).
 */
function aliasesOf(scope: ts.Node, local: string): Set<string> {
  const edges: Array<[string, string]> = [];
  visitDecls(scope, (d) => {
    if (ts.isIdentifier(d.name) && d.initializer && ts.isIdentifier(d.initializer)) edges.push([d.name.text, d.initializer.text]);
  });
  const names = new Set([local]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [a, b] of edges) {
      if (names.has(a) !== names.has(b)) {
        names.add(a);
        names.add(b);
        grew = true;
      }
    }
  }
  return names;
}

/** The function named `name` declared at the top of `sf`. */
function functionNamed(sf: ts.SourceFile, name: string): ts.FunctionDeclaration | undefined {
  return sf.statements.find((st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === name && !!st.body);
}

/** The local a factory returns under `property` (`return { router, callbackRouter }`). */
function returnedLocal(fn: ts.FunctionDeclaration, property: string): string | undefined {
  let found: string | undefined;
  const walk = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && node !== fn) return;
    if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression)) {
      for (const prop of node.expression.properties) {
        if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === property) found = prop.name.text;
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === property && ts.isIdentifier(prop.initializer)) {
          found = prop.initializer.text;
        }
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(fn);
  return found;
}

/**
 * Routers `names` takes from a factory (`const { router } = createX(...)`): for each, the factory's
 * file, its body and the local it returns under that name.
 */
function factoryRouters(file: string, sf: ts.SourceFile, imports: Parsed["imports"], names: Set<string>): Array<{ file: string; scope: ts.Node; local: string }> {
  const out: Array<{ file: string; scope: ts.Node; local: string }> = [];
  visitDecls(sf, (d) => {
    if (!ts.isObjectBindingPattern(d.name) || !d.initializer || !ts.isCallExpression(d.initializer)) return;
    const callee = d.initializer.expression;
    if (!ts.isIdentifier(callee)) return;
    const imported = imports.get(callee.text);
    const fnFile = imported?.file ?? file;
    const fn = functionNamed(parse(fnFile).sf, imported?.name ?? callee.text);
    if (!fn) return;
    for (const el of d.name.elements) {
      if (!ts.isIdentifier(el.name) || !names.has(el.name.text)) continue;
      const property = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
      const local = returnedLocal(fn, property);
      if (local) out.push({ file: fnFile, scope: fn, local });
    }
  });
  return out;
}

/** Routes on router `local` in `file` (within `scope`, the whole file by default), under `prefix`, following its `.use` of other routers. */
function routesOf(file: string, local: string, prefix: string, out: RouteEntry[], seen: Set<string>, scope?: ts.Node): void {
  const { sf, imports } = parse(file);
  const within = scope ?? sf;
  const key = `${file}#${within.pos}#${local}#${prefix}`;
  if (seen.has(key)) return;
  seen.add(key);
  const names = aliasesOf(within, local);
  visit(within, (call) => {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || !names.has(callee.expression.text)) return;
    const method = callee.name.text;
    const first = call.arguments[0];
    // `router.get("setting")` with no handler isn't a route.
    if (METHODS.has(method) && first && call.arguments.length > 1) {
      out.push({
        method: method.toUpperCase(),
        path: (prefix + pathText(first)).replace(/\/+/g, "/"),
        file: path.relative(SRC, file),
        line: sf.getLineAndCharacterOfPosition(call.getStart()).line + 1,
        guarded: call.arguments.some(isGuardCall),
      });
      return;
    }
    if (method === "use") follow(call, file, imports, prefix, prefixOf(first), out, seen);
  });
  for (const made of factoryRouters(file, sf, imports, names)) routesOf(made.file, made.local, prefix, out, seen, made.scope);
}

function follow(call: ts.CallExpression, file: string, imports: Parsed["imports"], prefix: string, sub: string | undefined, out: RouteEntry[], seen: Set<string>): void {
  for (const arg of call.arguments) {
    if (!ts.isIdentifier(arg)) continue;
    const imported = imports.get(arg.text);
    const mountPrefix = prefix + (sub ?? "");
    if (imported) {
      const target = parse(imported.file);
      const local = target.exports.get(imported.name) ?? imported.name;
      routesOf(imported.file, local, mountPrefix, out, seen);
    } else {
      // A router declared in this file (a middleware has no routes, so following it finds none).
      routesOf(file, arg.text, mountPrefix, out, seen);
    }
  }
}

/** Every mounted route, from src/http/routes.ts. */
function mountedRoutes(srcDir: string): RouteEntry[] {
  const entry = path.join(srcDir, "http", "routes.ts");
  const out: RouteEntry[] = [];
  routesOf(entry, "app", "", out, new Set());
  return out.map((r) => (r.file === path.relative(SRC, entry) ? { ...r, file: "http/routes.ts" } : r));
}

const BASELINE = path.join(SRC, "acl", "unguarded.json");
const key = (r: RouteEntry) => `${r.method} ${r.path} (${r.file})`;

describe("every mounted route declares its access policy", () => {
  const routes = mountedRoutes(SRC);

  it("finds the mounted routes", () => {
    expect(routes.length).toBeGreaterThan(400);
  });

  it("follows router aliases, routers a factory builds, and paths that aren't literals", () => {
    const keys = new Set(routes.map(key));
    for (const k of [
      "POST /surfaces/slack/config-token (surfaces/slack/routes/apps.ts)",
      "POST /surfaces/slack/events (surfaces/slack/routes/events.ts)",
      "POST /users/:userId/oauth/{type}/authorize (lib/classic-oauth-provider.ts)",
      "GET /{type}/callback (lib/mcp-oauth-provider.ts)",
      "POST /settings<connect.start> (routes/settings.ts)",
    ]) expect(keys).toContain(k);
  });

  it("has a guard() on every route not on the unguarded list, and the list holds only unguarded routes", () => {
    const unguarded = [...new Set(routes.filter((r) => !r.guarded).map(key))].sort();
    if (process.env["ACL_WRITE_BASELINE"] === "1") writeFileSync(BASELINE, `${JSON.stringify(unguarded, null, 2)}\n`);
    const listed = JSON.parse(readFileSync(BASELINE, "utf8")) as string[];
    expect({ newWithoutGuard: unguarded.filter((k) => !listed.includes(k)), guardedButListed: listed.filter((k) => !unguarded.includes(k)) })
      .toEqual({ newWithoutGuard: [], guardedButListed: [] });
  });
});
