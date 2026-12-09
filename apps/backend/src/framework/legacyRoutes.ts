/**
 * Legacy Express routes: routes with no contract in @xyne/spec, from before the typed API. No new
 * one may be added; every new route is a typed route (its contract in packages/spec/src/contract/api/,
 * its controller through controller(api.<route>, ...)). LEGACY_ROUTES (legacyRoutes.list.ts) lists
 * the ones left in our source, and only shrinks; PACKAGE_ROUTES (legacyRoutes.packages.ts) the ones a
 * package mounts (@xyne/workflow-sdk), which no source scan can see.
 *
 * Checked twice:
 *   - from the source, at commit and in CI (scripts/validate-api-contracts.mjs), which also keeps
 *     the list in step with the code;
 *   - here, at startup, on the routes the app really mounted, so a route the source scan cannot
 *     see (a router passed in under another name, one built by a factory or in a loop) is caught
 *     too: outside production it stops startup, in production it is logged.
 */
import type { Application } from 'express';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { isTypedRouter } from './api';
import { LEGACY_ROUTES } from './legacyRoutes.list';
import { PACKAGE_ROUTES } from './legacyRoutes.packages';
import { PRIVATE_LEGACY_ROUTES } from './legacyRoutes.private';

type Layer = {
  name?: string;
  handle?: { stack?: Layer[]; length?: number };
  route?: { path: unknown; methods: Record<string, boolean> };
  regexp?: { fast_slash?: boolean; fast_star?: boolean };
  match?: (path: string) => boolean;
};

/**
 * Every route mounted outside the typed routers, at any depth, once per registration: `METHOD path`,
 * and the anonymous functions mounted on a path that answer like a route (`app.use('/api/v1', (req,
 * res) => ...)`: fewer than three parameters; middleware takes `next`). Those have no path to read back (Express keeps a regexp), so they are matched with
 * layer.match. A router mounted at two paths is one set of registrations, so it is walked once.
 */
function mountedLegacyRoutes(
  stack: Layer[],
  out: { routes: string[]; uses: Layer[]; walked: Set<unknown> },
): typeof out {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const method of Object.keys(layer.route.methods)) {
        for (const path of paths) out.routes.push(`${method === '_all' ? 'ALL' : method.toUpperCase()} ${String(path)}`);
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      if (isTypedRouter(layer.handle) || out.walked.has(layer.handle)) continue;
      out.walked.add(layer.handle);
      mountedLegacyRoutes(layer.handle.stack, out);
    } else if (
      layer.name === '<anonymous>' &&
      !layer.regexp?.fast_slash &&
      !layer.regexp?.fast_star &&
      (layer.handle?.length ?? 0) < 3
    ) {
      // Only a function that answers itself, `(req, res)`: middleware takes `next` and passes on.
      out.uses.push(layer);
    }
  }
  return out;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A listed path as the mounted path it stands for. The list holds a literal path as written, and a
 * computed one by its source text: a template (`${PREFIX}/:id`) matches any text in place of each
 * `${...}`, a constant (CALLBACK_PATH) matches any path.
 */
function pathPattern(source: string): RegExp {
  if (!source.startsWith('/') && !source.startsWith('`')) return /^.*$/;
  const parts = source.replace(/^`|`$/g, '').split(/\$\{[^}]*\}/).map(escapeRegExp);
  return new RegExp(`^${parts.join('.*')}$`);
}

/** The listed routes, as method and path: `<file> <METHOD> <path>` (LEGACY_ROUTES), `<METHOD> <path>` (PACKAGE_ROUTES). */
function listedRoutes(): { method: string; source: string; path: RegExp }[] {
  const fromSource = [...LEGACY_ROUTES, ...PRIVATE_LEGACY_ROUTES].map((line) => line.split(' ').slice(1));
  const fromPackages = PACKAGE_ROUTES.map((line) => line.split(' '));
  return [...fromSource, ...fromPackages].map(([method, ...rest]) => ({
    method,
    source: rest.join(' '),
    path: pathPattern(rest.join(' ')),
  }));
}

/**
 * Fails startup (logs in production) when the app mounted an Express route the lists do not hold.
 * Each listed entry stands for one registration, so a new `POST /` is caught even when another
 * file's `POST /` is listed: literal paths are matched first, then computed ones.
 */
export function checkLegacyRoutes(app: Application): void {
  const router = (app as unknown as { _router?: { stack?: Layer[] } })._router;
  if (!router?.stack) return;
  const entries = listedRoutes().map((entry) => ({ ...entry, used: false }));
  const take = (matches: (entry: (typeof entries)[number]) => boolean): boolean => {
    const entry = entries.find((candidate) => !candidate.used && matches(candidate));
    if (entry) entry.used = true;
    return entry !== undefined;
  };
  const mounted = mountedLegacyRoutes(router.stack, { routes: [], uses: [], walked: new Set() });
  const routes = mounted.routes.map((route) => {
    const [method, ...rest] = route.split(' ');
    return { method, path: rest.join(' ') };
  });
  const unlisted = routes
    .filter((route) => !take((entry) => entry.method === route.method && entry.source === route.path))
    .filter((route) => !take((entry) => entry.method === route.method && entry.path.test(route.path)))
    .map((route) => `${route.method} ${route.path}`);
  for (const layer of mounted.uses) {
    const listed = take(
      (entry) =>
        entry.method === 'USE' &&
        (!entry.source.startsWith('/') || (typeof layer.match === 'function' && layer.match(entry.source))),
    );
    if (!listed) unlisted.push(`USE ${String(layer.regexp)} (an inline function mounted on a path)`);
  }
  if (unlisted.length === 0) return;
  const message =
    `[api] Express routes with no contract, not in LEGACY_ROUTES or PACKAGE_ROUTES (src/framework/legacyRoutes.*.ts): ${unlisted.join(', ')}. ` +
    'Write each as a typed route: its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...).';
  if (config.env === 'production') {
    logger.error(message);
    return;
  }
  throw new Error(message);
}
