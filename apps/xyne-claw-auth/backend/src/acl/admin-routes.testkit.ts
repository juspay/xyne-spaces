/**
 * Which routes an org admin or agent admin may use through that role, and which of them ask for the
 * passkey and write an audit row, read from the source: what each route's guard, middleware and handler can reach by name.
 * Not read: a function given to an object after its declaration, and what `import("./x.js").then(…)` uses of it.
 * For acl/coverage.test.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHANGES = new Set(["post", "put", "patch", "delete", "all"]);

/** `file#name` of a top-level declaration. */
type Id = string;
interface Module {
  /** What each top-level declaration mentions. */
  uses: Map<string, Set<Id>>;
  /** Local name → where it comes from (`file#name`, or `file#*` for a namespace). */
  names: Map<string, Id>;
  /** `export { a } from`, `export * from`. */
  reexports: Map<string, Id>;
  stars: string[];
  source: ts.SourceFile;
}

export interface AdminRoute {
  /** `routes/agents.ts DELETE /:slug` */
  route: string;
  /** Its verb (`ALL` for any) and the path its router was given. */
  verb: string;
  path: string;
  /** How it reaches a role: the names on the way, the last one a role. */
  byRole: Id[] | undefined;
  asks: boolean;
  audits: boolean;
}

function sources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(path.join(dir, e.name)) : /(?<!\.test|\.testkit|\.d)\.ts$/.test(e.name) ? [path.join(dir, e.name)] : [],
  );
}

const resolve = (from: string, spec: ts.Expression | undefined): string | undefined =>
  spec && ts.isStringLiteral(spec) && spec.text.startsWith(".") ? path.resolve(path.dirname(from), spec.text.replace(/\.js$/, ".ts")) : undefined;

function read(file: string): Module {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const m: Module = { uses: new Map(), names: new Map(), reexports: new Map(), stars: [], source };
  for (const s of source.statements) {
    if (ts.isImportDeclaration(s)) {
      const from = resolve(file, s.moduleSpecifier);
      const clause = s.importClause;
      if (!from || !clause) continue;
      if (clause.name) m.names.set(clause.name.text, `${from}#default`);
      const bound = clause.namedBindings;
      if (bound && ts.isNamespaceImport(bound)) m.names.set(bound.name.text, `${from}#*`);
      else if (bound) for (const e of bound.elements) m.names.set(e.name.text, `${from}#${(e.propertyName ?? e.name).text}`);
    } else if (ts.isExportDeclaration(s)) {
      const from = resolve(file, s.moduleSpecifier) ?? file;
      if (!s.exportClause) m.stars.push(from);
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) m.reexports.set(e.name.text, `${from}#${(e.propertyName ?? e.name).text}`);
    } else if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) m.reexports.set("default", `${file}#${s.expression.text}`);
    else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) m.names.set(d.name.text, `${file}#${d.name.text}`);
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) m.names.set(s.name.text, `${file}#${s.name.text}`);
  }
  for (const s of source.statements) {
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      const same = ts.isIdentifier(d.initializer) ? m.names.get(d.initializer.text) : undefined; // export const agentsRouter = router
      if (same) m.reexports.set(d.name.text, same);
      else m.uses.set(d.name.text, mentions(d.initializer, m, file));
    }
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) m.uses.set(s.name.text, mentions(s, m, file));
  }
  return m;
}

/** The top-level names a piece of code mentions, `ns.member` as that member (also of an awaited `import("./x.js")`, named or not). */
function mentions(node: ts.Node, m: Module, file: string): Set<Id> {
  const out = new Set<Id>();
  const spaces = new Map<string, Id>();
  /** The module `await import("./x.js")` gives. */
  const imported = (n: ts.Expression): string | undefined => {
    while (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n)) n = n.expression;
    return ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword ? resolve(file, n.arguments[0]) : undefined;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const from = imported(n.initializer);
      if (from && ts.isIdentifier(n.name)) spaces.set(n.name.text, `${from}#*`);
      else if (from && ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) out.add(`${from}#${((e.propertyName ?? e.name) as ts.Identifier).text}`);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const from = imported(n.expression);
      const id = from ? `${from}#*` : ts.isIdentifier(n.expression) ? spaces.get(n.expression.text) ?? m.names.get(n.expression.text) : undefined;
      if (id?.endsWith("#*")) out.add(id.slice(0, -1) + n.name.text);
      else visit(n.expression);
      return;
    }
    if (ts.isPropertyAssignment(n)) return visit(n.initializer);
    if (ts.isIdentifier(n)) {
      const id = m.names.get(n.text);
      if (id) out.add(id);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

/** The values a path may have: a name or `a.name` in it stands for every string its file (the one it is imported from) gives that name. */
function paths(node: ts.Expression, m: Module, modules: ReadonlyMap<string, Module>): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((e) => paths(e, m, modules));
  if (ts.isTemplateExpression(node)) return node.templateSpans.reduce((all, span) => all.flatMap((start) => paths(span.expression, m, modules).map((v) => start + v + span.literal.text)), [node.head.text]);
  const name = ts.isPropertyAccessExpression(node) ? node.name.text : node.getText();
  const { source } = modules.get(m.names.get(name)?.split("#")[0] ?? "") ?? m;
  const values: string[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isPropertyAssignment(n) || ts.isVariableDeclaration(n)) && n.name.getText() === name && n.initializer && ts.isStringLiteralLike(n.initializer)) values.push(n.initializer.text);
    ts.forEachChild(n, visit);
  };
  visit(source);
  // A path that can't be read here matches no mounted route, so the test names it.
  return values.length ? values : [`?${name}`];
}

/** Every mounted route that changes something, by the names its guard, middleware and handler reach. */
export function adminRoutes(roles: readonly Id[], asks: Id, audits: Id, onlySees: readonly Id[], src = SRC): AdminRoute[] {
  const abs = (id: Id) => path.join(src, id);
  const targets = { roles: new Set(roles.map(abs)), asks: new Set([abs(asks)]), audits: new Set([abs(audits)]), onlySees: new Set(onlySees.map(abs)) };
  const modules = new Map(sources(src).map((file) => [file, read(file)]));
  const home = (id: Id, seen = new Set<Id>()): Id | undefined => {
    const [file = "", name = ""] = id.split("#");
    const m = modules.get(file);
    if (!m || seen.has(id)) return undefined;
    seen.add(id);
    if (m.uses.has(name)) return id;
    const next = m.reexports.get(name);
    if (next) return home(next, seen);
    for (const star of m.stars) {
      const found = home(`${star}#${name}`, seen);
      if (found) return found;
    }
    return undefined;
  };
  const reach = (from: Iterable<Id>, goal: ReadonlySet<Id>, stop: ReadonlySet<Id> = new Set()): Id[] | undefined => {
    const seen = new Set<Id>(stop);
    const todo = [...from].map((id) => [id]);
    for (let way = todo.shift(); way; way = todo.shift()) {
      const at = home(way.at(-1)!);
      if (!at || seen.has(at)) continue;
      if (goal.has(at)) return way.map((id) => path.relative(src, id));
      seen.add(at);
      const [file = "", name = ""] = at.split("#");
      for (const next of modules.get(file)?.uses.get(name) ?? []) todo.push([...way, next]);
    }
    return undefined;
  };
  const found: Array<{ file: string; router: Id; verb: string; at: string; ids: Id[] }> = [];
  /** What runs before a router's routes: its own `use(…)` so far, and what it is mounted behind. */
  const before = new Map<Id, Id[]>();
  const add = (router: Id, ids: Id[]) => before.set(router, [...(before.get(router) ?? []), ...ids]);
  const mounts: Array<{ routers: Id[]; ids: Id[]; on: Id }> = [];
  const isRouter = (id: Id): boolean => /router$/i.test(id) || id.endsWith("#default");
  for (const [file, m] of modules) {
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
        const local = n.expression.expression.text;
        const router = home(m.names.get(local) ?? "") ?? `${file}#${local}`;
        const verb = n.expression.name.text;
        const first = n.arguments[0];
        const ids = n.arguments.flatMap((a) => [...mentions(a, m, file)]).map((id) => home(id) ?? id);
        if (/router|^app$/i.test(local) && verb === "use") {
          const routers = ids.filter(isRouter);
          if (routers.length) mounts.push({ routers, ids: ids.filter((id) => !isRouter(id)), on: router });
          else if (local !== "app") add(router, ids);
        } else if (CHANGES.has(verb) && n.arguments.length > 1 && first && /router|^app$/i.test(local)) {
          for (const at of paths(first, m, modules)) found.push({ file, router, verb: verb.toUpperCase(), at, ids: [...(before.get(router) ?? []), ...ids] });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(m.source);
  }
  /** What a router is mounted behind, up to the app; undefined for one that isn't mounted. */
  const behind = (router: Id, seen: readonly Id[] = []): Id[] | undefined => {
    if (router.endsWith("#app")) return [];
    const ways = mounts.filter((m) => m.routers.includes(router) && !seen.includes(m.on)).flatMap((m) => {
      const above = behind(m.on, [...seen, router]);
      return above ? [[...m.ids, ...(before.get(m.on) ?? []), ...above]] : [];
    });
    return ways.length ? ways.flat() : undefined;
  };
  return found.flatMap(({ file, router, verb, at, ids }) => {
    const above = behind(router);
    if (!above) return [];
    const all = [...ids, ...above];
    return [{ route: `${path.relative(src, file)} ${verb} ${at}`, verb, path: at, byRole: reach(all, targets.roles, targets.onlySees), asks: !!reach(all, targets.asks), audits: !!reach(all, targets.audits) }];
  });
}
