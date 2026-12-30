/**
 * Which routes an org admin or agent admin may use through that role, and which of them ask for the
 * passkey, read from the source: what each route's guard, middleware and handler can reach by name.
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
  /** Whether this is the registration of a mounted route, by its verb and the path its router was given. */
  registers: (verb: string, path: string) => boolean;
  /** Its path is put together at run time: it may register several. */
  computed: boolean;
  /** How it reaches a role: the names on the way, the last one a role. */
  byRole: Id[] | undefined;
  asks: boolean;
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
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) { if (ts.isIdentifier(d.name) && d.initializer) m.uses.set(d.name.text, mentions(d.initializer, m, file)); }
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) m.uses.set(s.name.text, mentions(s, m, file));
  }
  return m;
}

/** The top-level names a piece of code mentions, `ns.member` as that member, `import("./x.js")` as all it takes from it. */
function mentions(node: ts.Node, m: Module, file: string): Set<Id> {
  const out = new Set<Id>();
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer) {
      const call = ts.isAwaitExpression(n.initializer) ? n.initializer.expression : n.initializer;
      const from = ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword ? resolve(file, call.arguments[0]) : undefined;
      if (from) for (const e of n.name.elements) out.add(`${from}#${((e.propertyName ?? e.name) as ts.Identifier).text}`);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const id = ts.isIdentifier(n.expression) ? m.names.get(n.expression.text) : undefined;
      if (id?.endsWith("#*")) out.add(id.replace("*", n.name.text));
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

/** Whether the route's guard lets a person in; a `who` that isn't written out here counts as yes. */
function takesPeople(route: ts.CallExpression): boolean {
  let who: ts.Expression | undefined;
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "who") who ??= n.initializer;
    else ts.forEachChild(n, visit);
  };
  for (const a of route.arguments) if (ts.isCallExpression(a)) visit(a);
  return !who || !ts.isArrayLiteralExpression(who) || who.elements.some((e) => !ts.isStringLiteral(e) || e.text === "user" || e.text === "public");
}

/** Every route registered in src that changes something, by the names its guard, middleware and handler reach. */
export function adminRoutes(roles: readonly Id[], asks: Id, onlySees: readonly Id[], src = SRC): AdminRoute[] {
  const abs = (id: Id) => path.join(src, id);
  const targets = { roles: new Set(roles.map(abs)), asks: new Set([abs(asks)]), onlySees: new Set(onlySees.map(abs)) };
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
  const found: Array<{ file: string; router: Id; verb: string; text: string; ids: Id[]; people: boolean }> = [];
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
          for (const p of ts.isArrayLiteralExpression(first) ? first.elements : [first]) {
            const text = ts.isStringLiteralLike(p) ? p.text : ts.isTemplateExpression(p) ? p.getText().slice(1, -1) : `\${${p.getText()}}`;
            found.push({ file, router, verb: verb.toUpperCase(), text, ids: [...(before.get(router) ?? []), ...ids], people: takesPeople(n) });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(m.source);
  }
  return found.map(({ file, router, verb, text, ids, people }) => {
    const behind = [...ids, ...mounts.filter((m) => m.routers.includes(router)).flatMap((m) => m.ids)];
    const parts = text.split(/\$\{[^}]*\}/);
    const like = new RegExp(`^${parts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+")}$`);
    return {
      route: `${path.relative(src, file)} ${verb} ${text}`,
      registers: (on, at) => (verb === "ALL" || on === verb) && like.test(at),
      computed: parts.length > 1,
      byRole: people ? reach(behind, targets.roles, targets.onlySees) : undefined,
      asks: !!reach(behind, targets.asks),
    };
  });
}
