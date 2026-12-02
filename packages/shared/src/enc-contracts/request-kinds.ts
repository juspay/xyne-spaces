import { api } from '../api/index.js';
import { requestContractOf, routeContracts, type AnyRouteContract } from './api-route.js';
import { matchesRoute, normalizeRequestPath } from './route-match.js';
import type { UnreadableKind } from './unreadable-kind.js';

let contracts: AnyRouteContract[] | undefined;

/**
 * The kind of each unreadable body field of the route `method` + `path` matches, from its
 * contract; undefined when no route contract matches. `path` may carry a query string and the
 * `/api` prefix.
 */
export function routeFieldKinds(method: string, path: string): Readonly<Record<string, UnreadableKind>> | undefined {
  contracts ??= routeContracts(api);
  const normalized = normalizeRequestPath(path);
  const contract = contracts.find(c => matchesRoute(c.key, method, normalized));
  return contract ? requestContractOf(contract)?.fieldKinds : undefined;
}
