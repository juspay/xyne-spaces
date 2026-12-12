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
 *
 * A dispatch router (typedDispatchRouter, the SDK dispatcher) is skipped like the typed routers:
 * each of its routes runs a typed route through callTyped. Instead, every contract a mounted one
 * serves must be a mounted typed route.
 */
import type { Application } from 'express';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { isDispatchRouter, isTypedRouter, unmountedDispatchedContracts } from './api';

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
function mountedExpressRoutes(stack: Layer[], out: { routes: string[]; walked: Set<unknown>; dispatch: Set<unknown> }): typeof out {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const method of Object.keys(layer.route.methods)) {
        for (const path of paths) out.routes.push(`${method === '_all' ? 'ALL' : method.toUpperCase()} ${String(path)}`);
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      // A dispatch router's routes each serve a typed route: checked against the mounted ones instead.
      if (isDispatchRouter(layer.handle)) out.dispatch.add(layer.handle);
      if (isTypedRouter(layer.handle) || out.walked.has(layer.handle)) continue;
      out.walked.add(layer.handle);
      mountedExpressRoutes(layer.handle.stack, out);
    }
  }
  return out;
}

/**
 * Fails startup (logs in production) when the app mounted any Express route outside the typed
 * routers, or a dispatch router serving a contract that is not a mounted typed route.
 */
export function checkNoExpressRoutes(app: Application): void {
  const router = (app as unknown as { _router?: { stack?: Layer[] } })._router;
  if (!router?.stack) return;
  const { routes, dispatch } = mountedExpressRoutes(router.stack, { routes: [], walked: new Set(), dispatch: new Set() });
  const unmounted = [...dispatch].flatMap((dispatcher) => unmountedDispatchedContracts(dispatcher));
  if (routes.length === 0 && unmounted.length === 0) return;
  const message = [
    routes.length > 0
      ? `[api] Express routes with no contract: ${routes.join(', ')}. ` +
        'Write each as a typed route: its contract in packages/spec/src/contract/api/, its controller through controller(api.<route>, ...).'
      : '',
    unmounted.length > 0
      ? `[api] Dispatch routes (typedDispatchRouter) serving contracts that are not mounted typed routes: ${unmounted.join(', ')}. ` +
        'Place each controller in its routes file (api/routes.ts, api/sdk/sdk-routes.ts).'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (config.env === 'production') {
    logger.error(message);
    return;
  }
  throw new Error(message);
}
