/**
 * What both screens (the dashboard and Claw's own pages) send to claw-auth, read from their source:
 * each call's method, path and the approvals it names. For routes/admin-passkey.routes.test.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APPS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCREENS = ["dashboard/src", "xyne-claw-auth/frontend/src"].map((dir) => path.join(APPS, dir));
/** The helpers that call claw-auth, and `fetch`, which can name no approval. */
const SENDERS = new Set(["request", "clawRequest", "clawApiRequest", "fetch"]);
/** What the source doesn't say: any text. */
const ANY = "\0";

export interface ScreenCall {
  /** `dashboard/src/services/claw/clawOrgService.ts:72` */
  at: string;
  /** Empty: not said here, so any. */
  methods: string[];
  /** Below `/api/v1`, as a pattern for one route: `/agents/:slug`. */
  isFor: (route: string) => boolean;
  /** Whether a name is one of the approvals the call names. */
  approves: (action: string) => boolean;
  /** Whether it names any. */
  named: boolean;
  /** Its path can't be read here (a `fetch` isn't counted: most go to Spaces). */
  unread: boolean;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "__tests__" ? [] : sources(path.join(dir, e.name))) : /(?<!\.test|\.d)\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [],
  );
}

const pattern = (value: string) => new RegExp(`^${value.split(ANY).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

function calls(file: string): ScreenCall[] {
  const text = readFileSync(file, "utf8");
  if (![...SENDERS].some((name) => text.includes(name))) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const named = new Map<string, ts.Node[]>();
  const invoked = new Map<string, ts.CallExpression[]>();
  const all: ts.CallExpression[] = [];
  const add = <T>(map: Map<string, T[]>, name: string, value: T) => map.set(name, [...(map.get(name) ?? []), value]);
  const index = (n: ts.Node): void => {
    if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isParameter(n)) && n.name && ts.isIdentifier(n.name)) add(named, n.name.text, n);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      add(invoked, n.expression.text, n);
      if (SENDERS.has(n.expression.text)) all.push(n);
    }
    ts.forEachChild(n, index);
  };
  index(source);

  /** The declaration a name means at `at`: the one in the nearest scope around it. */
  const declared = (id: ts.Identifier): ts.Node | undefined => {
    const scope = (d: ts.Node) => { let n = ts.isVariableDeclaration(d) ? d.parent.parent : d.parent; while (n && !ts.isBlock(n) && !ts.isSourceFile(n) && !ts.isFunctionLike(n)) n = n.parent; return n; };
    for (let n: ts.Node | undefined = id; n; n = n.parent) {
      const found = named.get(id.text)?.find((d) => scope(d) === n && !(d.pos <= id.pos && id.end <= d.end && ts.isVariableDeclaration(d)));
      if (found) return found;
    }
    return undefined;
  };
  /** What an expression may be, down to what makes it: a name's value, a function's result, a parameter's arguments. */
  const made = (n: ts.Node, seen: readonly ts.Node[] = []): ts.Node[] => {
    if (seen.includes(n)) return [n];
    const on = (next: ts.Node) => made(next, [...seen, n]);
    if (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n) || ts.isAsExpression(n)) return on(n.expression);
    if (ts.isConditionalExpression(n)) return [n.whenTrue, n.whenFalse].flatMap(on);
    if (ts.isIdentifier(n) || (ts.isCallExpression(n) && ts.isIdentifier(n.expression))) {
      const d = declared(ts.isIdentifier(n) ? n : (n.expression as ts.Identifier));
      if (!d) return [n];
      if (ts.isParameter(d)) {
        const fn = d.parent;
        const name = ts.isFunctionDeclaration(fn) ? fn.name?.text : ts.isVariableDeclaration(fn.parent) ? fn.parent.name.getText() : undefined;
        const given = (invoked.get(name ?? "") ?? []).map((c) => c.arguments[fn.parameters.indexOf(d)] ?? d.initializer);
        return given.length ? given.flatMap((g) => (g ? on(g) : [])) : [n];
      }
      const value = ts.isVariableDeclaration(d) ? d.initializer : d;
      if (!value) return [n];
      if (!ts.isCallExpression(n)) return on(value);
      if (!ts.isFunctionLike(value) || !("body" in value) || !value.body) return [n];
      if (!ts.isBlock(value.body)) return on(value.body);
      const results: ts.Node[] = [];
      const visit = (b: ts.Node): void => { if (ts.isReturnStatement(b) && b.expression) results.push(...on(b.expression)); else if (!ts.isFunctionLike(b)) ts.forEachChild(b, visit); };
      visit(value.body);
      return results;
    }
    return [n];
  };
  /** The texts an expression may be, ANY for what can't be read. */
  const texts = (e: ts.Node): string[] => made(e).flatMap((n) => {
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isArrayLiteralExpression(n)) return n.elements.flatMap(texts);
    if (ts.isTemplateExpression(n)) return n.templateSpans.reduce((starts, span) => starts.flatMap((start) => texts(span.expression).map((v) => start + v + span.literal.text)), [n.head.text]);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return texts(n.left).flatMap((l) => texts(n.right).map((r) => l + r));
    return [ANY];
  });
  /** What the options of a call say for `name`. */
  const option = (init: ts.Node | undefined, name: string): string[] => (init ? made(init) : []).flatMap((n) => {
    if (!ts.isObjectLiteralExpression(n)) return ts.isIdentifier(n) && n.text === "undefined" ? [] : [ANY];
    return n.properties.flatMap((p) => {
      if (ts.isSpreadAssignment(p)) return option(p.expression, name).filter((v) => v !== ANY);
      if (!p.name || p.name.getText() !== name) return [];
      return ts.isPropertyAssignment(p) ? texts(p.initializer) : ts.isShorthandPropertyAssignment(p) ? texts(p.name) : [ANY];
    });
  });

  return all.flatMap((call) => {
    const [url, init] = call.arguments;
    if (!url) return [];
    const at = `${path.relative(APPS, file)}:${source.getLineAndCharacterOfPosition(call.getStart()).line + 1}`;
    const api = (call.expression as ts.Identifier).text === "clawApiRequest";
    // `?check=1` only asks whether a change is allowed.
    const paths = texts(url).filter((u) => !u.includes("?check=1")).map((u) => (api ? u : u.split("/api/v1")[1])).flatMap((u) => (u === undefined ? [] : [u.split("?")[0]!]));
    const methods = option(init, "method").filter((v) => v !== ANY).map((v) => v.toUpperCase());
    const saysMethod = methods.length > 0 || !option(init, "method").length;
    const names = option(init, "approves").filter((v) => v !== ANY);
    return [{
      at,
      methods: saysMethod && !methods.length ? ["GET"] : methods,
      isFor: (route: string) => paths.some((p) => {
        const parts = p.split("/");
        const wanted = route.split("/");
        // A last part that can't be read may be a query.
        return parts.length === wanted.length && wanted.every((w, i) => (w.startsWith(":") ? parts[i] !== "" : pattern(parts[i]!).test(w)));
      }),
      approves: (action: string) => names.some((name) => pattern(name).test(action)),
      named: names.length > 0,
      unread: (call.expression as ts.Identifier).text !== "fetch" && texts(url).some((u) => (api ? u : u.split("/api/v1")[1] ?? u).startsWith(ANY)),
    }];
  });
}

export const screenCalls = (): ScreenCall[] => SCREENS.flatMap(sources).flatMap(calls);
