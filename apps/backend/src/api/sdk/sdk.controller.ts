/**
 * The SDK API's service endpoints, which need no login: `GET /api/sdk/version` and
 * `GET /api/sdk/health`, so a probe can tell "the API is misconfigured" from "your session is bad".
 *
 * They answer as the SDK router's other responses do: with the request's correlation id in
 * `X-Request-Id` and one `[sdk] call` log line (handler.ts `requestId`, `callLog`), which the
 * typed routes, mounted before the SDK router, do not otherwise get.
 */

import { api } from '@xyne/spec';
import { randomUUID } from 'node:crypto';
import { ContractError, controller, type Reply } from '@/framework/api';
import { logger, loggerContext } from '@/utils/logger';
import { REQUEST_ID_HEADER } from './errors';
import { readsAvailable } from './query';

/**
 * The request's correlation id on the answer, as `requestId` sets it: the id `requestLogger`
 * stamped on every log line of this request (from `X-Request-Id`, or minted there).
 */
function echoRequestId(reply: Reply): string {
  const id = loggerContext.getStore()?.requestId ?? `req_${randomUUID()}`;
  reply.header(REQUEST_ID_HEADER, id);
  return id;
}

/** The call log line `callLog` writes for every /api/sdk request; these have no user and no operation. */
function logCall(requestId: string, path: string, status: number, startedAt: number): void {
  const payload = { requestId, method: 'GET', path, status, durationMs: Date.now() - startedAt };
  if (status >= 500) logger.error('[sdk] call', payload);
  else logger.info('[sdk] call', payload);
}

/** GET /api/sdk/version */
export const sdkVersion = controller(api.sdk.version, async ({ route }, reply) => {
  const startedAt = Date.now();
  const requestId = echoRequestId(reply);
  logCall(requestId, route.path, 200, startedAt);
  return { version: 'v3' as const, versions: ['v3'], service: 'xyne-spaces-api' as const };
});

/** GET /api/sdk/health: 200 when reads can be served, else 503 `degraded` with the reason. */
export const sdkHealth = controller(api.sdk.health, async ({ route }, reply) => {
  const startedAt = Date.now();
  const requestId = echoRequestId(reply);
  if (!readsAvailable()) {
    logCall(requestId, route.path, 503, startedAt);
    // Not an error envelope: the degraded health report, as the route has always answered it.
    throw new ContractError(503, {
      status: 'degraded',
      reads: {
        available: false,
        reason:
          'No read replica configured (DATABASE_READ_REPLICA_POOL_URL) and this is a production deployment, ' +
          'which does not fall back to the primary pool.',
      },
    } as unknown as ConstructorParameters<typeof ContractError>[1]);
  }
  logCall(requestId, route.path, 200, startedAt);
  return { status: 'ok' as const, reads: { available: true as const } };
});
