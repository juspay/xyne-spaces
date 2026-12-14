/**
 * The Xyne Spaces public SDK API.
 *
 * A thin authenticated surface over machinery that already exists. It owns
 * exactly five concerns:
 *
 *   v1/          the operation map, argument parsers and operation calls every version builds on
 *   v3/          the live surface: v1's operations plus the Claw product API (claw/), for
 *                clients that speak transit encryption; v1 and v2 are retired (retired.ts)
 *   direct.ts    the SDK dispatcher: every address of /api/sdk/v3 and the typed route it runs
 *   query.ts     run one catalog query
 *   mutation.ts  run one catalog mutator
 *   handler.ts   request id and one error envelope
 *   sdk.controller.ts, auth-sso/
 *                the typed routes: /version, /health, the SSO device flow, the retired versions'
 *                endpoints, and the SDK API's own routes (sdkApi: /query, /mutate,
 *                /encryption-rules, /me, the Claw relay...)
 *
 * Authentication is `authenticateSdk` (the dashboard's session login, also taking the session
 * as a Bearer header), passed in where this router is mounted — see `app.ts`.
 *
 * Everything else — ACL, Vespa indexing, side effects, sequence allocation — is
 * reached through code the app itself uses, never reimplemented here.
 */

import { Router } from 'express';
import { callLog, errorHandler, requestId } from './handler';
import { createSdkV3Router } from './v3';

/**
 * The plumbing every request to `/api/sdk/*` gets, mounted before the authenticated router.
 * The unauthenticated service endpoints (`/version`, `/health`) are typed routes
 * (sdk.controller.ts), so a probe can tell "the API is misconfigured" from "your session is bad".
 *
 * `requestId` and `callLog` live here rather than in the authenticated router: each is
 * `router.use()` with no path, so it runs for every request to `/api/sdk/*` that reaches the
 * SDK routers — mounting order in `app.ts` guarantees this one sees the request first. That is
 * also why a request the auth middleware rejects still gets its call log line.
 */
export function createSdkPublicRouter(): Router {
  const router = Router();

  router.use(requestId);
  router.use(callLog);

  return router;
}

/**
 * The authenticated part of the API. `app.ts` mounts this behind
 * `authenticateSdk`, passed explicitly rather than applied inside — see that file.
 */
export function createSdkRouter(): Router {
  const router = Router();

  router.use('/v3', createSdkV3Router());

  router.use(errorHandler);

  return router;
}
