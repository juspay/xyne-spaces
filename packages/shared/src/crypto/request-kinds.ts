import { api, requestContractOf, routeContracts, type AnyRouteContract, type UnreadableKind } from '@xyne/spec';
import { matchesRoute, normalizeRequestPath } from './route-match.js';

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
