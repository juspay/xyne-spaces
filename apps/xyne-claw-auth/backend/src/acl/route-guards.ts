/**
 * The route contract's check (acl/guard.ts): every route claw-auth mounts has a `guard()`, except
 * the ones still listed in acl/unguarded.json, a list that may only shrink (it is empty). A new
 * route without a guard fails, and so does a listed route that got one but is still on it.
 * scripts/check-route-guards.ts runs it in the image build; acl/coverage.test.ts runs it too.
 *
 * The routes are the real app's: http/routes.ts mountRoutes builds it (nothing connects until a
 * request needs it), and the check walks the mounted router stack, routers within routers. A
 * route is guarded when one of its handlers is a guard() (tagged with GUARDED). The routers the
 * ESLint rule exempts as unmounted (eslint.config.mjs) must not be mounted, and must still need
 * the exemption (a route without a guard).
 *
 * Importing this module patches express's Router.use to record mount paths: import it before
 * the routes are built.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import express, { type Express, type Router } from "express";
import { GUARDED } from "./guard.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = path.resolve(SRC, "..");
const BASELINE = path.join(SRC, "acl", "unguarded.json");

interface Layer {
  handle: ((...args: unknown[]) => unknown) & { stack?: Layer[]; [GUARDED]?: unknown };
  route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] };
  /** The path the layer was mounted at (`use(path, …)`), recorded by the patch below. */
  mountPath?: unknown;
}

// Express 4 keeps a mount's path only as a regexp: record it as `use` adds the layer.
const routerProto = express.Router as unknown as { use: (...args: unknown[]) => unknown };
const use = routerProto.use;
routerProto.use = function (this: { stack: Layer[] }, ...args: unknown[]) {
  const before = this.stack.length;
  const out = use.apply(this, args);
  const first = args[0];
  const mountPath = typeof first === "string" || Array.isArray(first) || first instanceof RegExp ? first : "/";
  for (const layer of this.stack.slice(before)) layer.mountPath = mountPath;
  return out;
};

export interface RouteEntry {
  method: string;
  path: string;
  guarded: boolean;
}

function join(prefix: string, sub: unknown): string {
  const text = typeof sub === "string" ? sub : Array.isArray(sub) ? `[${sub.join("|")}]` : sub instanceof RegExp ? `<${sub.source}>` : "";
  return `${prefix}/${text}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
}

/** Every route on `stack` and the routers it mounts, and the routers reached. */
export function walk(stack: Layer[], prefix = "", out: RouteEntry[] = [], routers = new Set<unknown>()): { routes: RouteEntry[]; routers: Set<unknown> } {
  for (const layer of stack) {
    if (layer.route) {
      const guarded = layer.route.stack.some((l) => !!l.handle[GUARDED]);
      for (const method of Object.keys(layer.route.methods)) {
        out.push({ method: method.toUpperCase(), path: join(prefix, layer.route.path), guarded });
      }
    } else if (Array.isArray(layer.handle.stack)) {
      routers.add(layer.handle);
      walk(layer.handle.stack, join(prefix, layer.mountPath), out, routers);
    }
  }
  return { routes: out, routers };
}

export function stackOf(app: Express): Layer[] {
  return (app as unknown as { _router: { stack: Layer[] } })._router.stack;
}

/** The name `local` is exported under in `text` (through a `const local = other` alias too). */
function exportName(text: string, local: string): string | undefined {
  const renamed = new RegExp(`export\\s*\\{[^}]*\\b${local}\\s+as\\s+(\\w+)`).exec(text)?.[1];
  if (renamed) return renamed;
  if (new RegExp(`export\\s+default\\s+${local}\\b`).test(text)) return "default";
  if (new RegExp(`export\\s+const\\s+${local}\\b`).test(text)) return local;
  const alias = new RegExp(`const\\s+${local}\\s*=\\s*(\\w+);`).exec(text)?.[1];
  return alias ? exportName(text, alias) : undefined;
}

/** The router an exemption names, by the name its file exports it under. */
async function exemptRouter(entry: string): Promise<Router | undefined> {
  const [file = "", local = ""] = entry.split("#");
  const abs = path.join(BACKEND, file);
  const exported = exportName(readFileSync(abs, "utf8"), local);
  if (!exported) return undefined;
  const mod = (await import(pathToFileURL(abs).href)) as Record<string, unknown>;
  return mod[exported] as Router | undefined;
}

/** The ESLint rule's verbs (eslint-rules/acl.mjs) and `file#router` exemptions (eslint.config.mjs). */
async function lintRules(): Promise<{ verbs: ReadonlySet<string>; exemptions: string[] }> {
  const rules = (await import(pathToFileURL(path.join(BACKEND, "eslint-rules", "acl.mjs")).href)) as { ROUTE_METHODS: ReadonlySet<string> };
  const config = ((await import(pathToFileURL(path.join(BACKEND, "eslint.config.mjs")).href)) as { default: Array<{ rules?: Record<string, unknown> }> }).default;
  const rule = config.map((c) => c.rules?.["acl/route-needs-guard"]).find(Boolean) as [string, { unmountedRouters: string[] }];
  return { verbs: rules.ROUTE_METHODS, exemptions: rule[1].unmountedRouters };
}

const key = (r: RouteEntry) => `${r.method} ${r.path}`;

/**
 * The real app's routes, and what breaks the contract: a mounted route with no guard and not
 * listed, a listed route that is guarded or gone, a stale or mounted ESLint exemption. With
 * ACL_WRITE_BASELINE=1 the unguarded list is rewritten first.
 */
export async function checkRouteGuards(): Promise<{ routes: RouteEntry[]; problems: string[] }> {
  const { mountRoutes } = await import("../http/routes.js");
  const app = express();
  mountRoutes(app);
  const mounted = walk(stackOf(app));
  const { verbs, exemptions } = await lintRules();
  const problems: string[] = [];

  if (mounted.routes.length < 400) problems.push(`only ${mounted.routes.length} routes found: the walk missed the app's routers`);
  for (const verb of new Set(mounted.routes.map((r) => r.method.toLowerCase()))) {
    if (!verbs.has(verb)) problems.push(`verb ${verb} is not one the ESLint rule knows`);
  }

  const unguarded = [...new Set(mounted.routes.filter((r) => !r.guarded).map(key))].sort();
  if (process.env["ACL_WRITE_BASELINE"] === "1") writeFileSync(BASELINE, `${JSON.stringify(unguarded, null, 2)}\n`);
  const listed = JSON.parse(readFileSync(BASELINE, "utf8")) as string[];
  for (const k of unguarded) if (!listed.includes(k)) problems.push(`no guard(): ${k}`);
  for (const k of listed) if (!unguarded.includes(k)) problems.push(`acl/unguarded.json lists a guarded or unmounted route: ${k}`);

  for (const entry of exemptions) {
    const router = await exemptRouter(entry);
    if (!router) problems.push(`unmountedRouters ${entry}: no such exported router`);
    else if (mounted.routers.has(router)) problems.push(`unmountedRouters ${entry}: mounted`);
    else if (walk((router as unknown as { stack: Layer[] }).stack).routes.every((r) => r.guarded)) problems.push(`unmountedRouters ${entry}: every route has a guard`);
  }
  return { routes: mounted.routes, problems };
}
