/**
 * The Xyne Spaces public SDK API (/api/sdk).
 *
 * A thin authenticated surface over machinery that already exists:
 *
 *   v1/          the operation map, argument parsers and operation calls every version builds on
 *   v3/          the live version, for clients that speak transit encryption; v1 and v2 are
 *                retired (retired.ts)
 *   direct.ts    every address of /api/sdk/v3: the SDK API's own routes and its copies of product
 *                routes, each a typed route with the SDK's steps (mountSdkRoutes)
 *   query.ts     run one catalog query
 *   mutation.ts  run one catalog mutator
 *   handler.ts   request id, call log and the one error envelope (sdkRouteSteps)
 *   sdk.controller.ts, auth-sso/
 *                the typed routes: /version, /health, the SSO device flow, the retired versions'
 *                endpoints, and the SDK API's own routes (sdkApi: /query, /mutate,
 *                /encryption-rules, /me, /channels-desk/tickets)
 *
 * Claw, and radar and connectors, which Claw powers, come in SDK 0.5.0: their routes are kept
 * here commented out.
 *
 * Authentication is `authenticateSdk` (the dashboard's session login, also taking the session as a
 * Bearer header, or an app guest token), each route's login step.
 *
 * Everything else — ACL, Vespa indexing, side effects, sequence allocation — is reached through
 * code the app itself uses, never reimplemented here.
 */

import { mountSdkRoutes as mountRoutes } from './direct';
import { sdkRoutes } from './sdk-routes';

/** Mounts every address of /api/sdk/v3 (direct.ts), with the SDK API's own routes file. */
export function mountSdkRoutes(): void {
  mountRoutes(sdkRoutes);
}
