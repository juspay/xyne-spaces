/**
 * No Express routes: every route is a typed route (its contract in packages/spec/src/contract/api/
 * or contract/internal-api/, its controller through controller(api.<route>, ...)). There is no list
 * of exceptions.
 *
 * Checked twice:
 *   - from the source, at commit and in CI (scripts/validate-api-contracts.mjs): any Express route
 *     registration in apps/backend/src fails;
 *   - here, at startup, on the routes the app really mounted, so a route the source scan cannot
 *     see (a router passed in under another name, one built by a factory or in a loop, one a
 *     package mounts) is caught too: outside production it stops startup, in production it is logged.
 */
import type { Application } from 'express';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { isTypedRouter } from './api';

type Layer = {
  name?: string;
  handle?: { stack?: Layer[] };
  route?: { path: unknown; methods: Record<string, boolean> };
};

/**
 * Every route mounted outside the typed routers, at any depth, once per registration: `METHOD path`.
 * A router mounted at two paths is one set of registrations, so it is walked once.
 *
 * A function mounted with `use(path, fn)` that answers instead of passing on is not checked here:
 * at runtime it cannot be told from middleware. The source scan (scripts/validate-api-contracts.mjs)
 * reads its body and refuses it.
 */
function mountedExpressRoutes(stack: Layer[], out: { routes: string[]; walked: Set<unknown> }): typeof out {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const method of Object.keys(layer.route.methods)) {
        for (const path of paths) out.routes.push(`${method === '_all' ? 'ALL' : method.toUpperCase()} ${String(path)}`);
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      if (isTypedRouter(layer.handle) || out.walked.has(layer.handle)) continue;
      out.walked.add(layer.handle);
      mountedExpressRoutes(layer.handle.stack, out);
    }
  }
  return out;
}

/** Fails startup (logs in production) when the app mounted any Express route outside the typed routers. */
export function checkNoExpressRoutes(app: Application): void {
  const router = (app as unknown as { _router?: { stack?: Layer[] } })._router;
  if (!router?.stack) return;
  const { routes } = mountedExpressRoutes(router.stack, { routes: [], walked: new Set() });
  if (routes.length === 0) return;
  const message =
    `[api] Express routes with no contract: ${routes.join(', ')}. ` +
    'Write each as a typed route: its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...).';
  if (config.env === 'production') {
    logger.error(message);
    return;
  }
  throw new Error(message);
}
