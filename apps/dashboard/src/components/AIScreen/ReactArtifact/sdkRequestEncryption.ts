import {
  encryptBodyWithRule,
  encryptField,
  findRequestRule,
  getClientManifest,
  isMoreSpecificRoute,
  matchesRoute,
} from '@xyne/shared';
import { getEncryptionState, isEncryptionReady } from '../../../machines/encryptionMachine';
import { encryptSdkMutation, loadRules, SDK_MUTATE_PATH } from './sdkMutationEncryption';

/** The SDK API's address; the rules name its routes relative to it. */
const SDK_V3_PREFIX = '/api/sdk/v3';

/**
 * The rule entry for `method` + `pathname` (`/api/sdk/v3/tickets/t1`): the most specific SDK
 * address (`POST /tickets/:ticketId`) of `routes` that matches it.
 */
function routeEntry(
  routes: NonNullable<Awaited<ReturnType<typeof loadRules>>['routes']>,
  method: string,
  pathname: string,
): { name: string; route: string; plaintextFiles?: boolean } | undefined {
  if (!pathname.startsWith(`${SDK_V3_PREFIX}/`)) return undefined;
  const path = pathname.slice(SDK_V3_PREFIX.length);
  let found: string | undefined;
  for (const address of Object.keys(routes)) {
    if (!matchesRoute(address, method, path)) continue;
    if (!found || isMoreSpecificRoute(address, found)) found = address;
  }
  return found === undefined ? undefined : routes[found];
}

/**
 * An artifact app's JSON write to the SDK API (`body`, as the app sent it), with the fields its
 * route's manifest rule has the client encrypt encrypted for the viewer's transit key, as the
 * dashboard's own requests to the same routes are. `/mutate` follows its mutator's rule
 * (encryptSdkMutation). The SDK address names the rule (`GET /encryption-rules` `routes`): a
 * product route's when the SDK serves one, by that route's method and path. Returned unchanged
 * when the address has no rule, the body is not a JSON object, or client encryption is off; the
 * server then refuses what its rule does not allow.
 */
export async function encryptSdkRequest(
  method: string,
  pathname: string,
  body: string,
): Promise<string> {
  if (pathname === SDK_MUTATE_PATH) return encryptSdkMutation(body);
  const { keyring, apiClientEncryptionEnabled } = getEncryptionState();
  const manifest = getClientManifest();
  if (!isEncryptionReady() || !apiClientEncryptionEnabled || !keyring || !manifest) return body;

  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return body;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return body;

  const routes = (await loadRules()).routes;
  const entry = routes ? routeEntry(routes, method, pathname) : undefined;
  if (!entry) return body;
  const [ruleMethod, rulePath] = entry.route.split(' ');
  const rule = ruleMethod && rulePath ? findRequestRule(manifest, ruleMethod, rulePath) : undefined;
  if (!rule) return body;

  const { body: encrypted } = await encryptBodyWithRule(
    data as Record<string, unknown>,
    rule,
    value => encryptField(value, keyring),
  );
  return encrypted === data ? body : JSON.stringify(encrypted);
}
