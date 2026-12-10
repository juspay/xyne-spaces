// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * The SDK API's service information: which API versions it speaks, and whether it can serve
//  * reads, so a probe can tell "the API is misconfigured" from "your session is bad".
//  *
//  * Formerly served (no login) as `GET /api/sdk/version` and `GET /api/sdk/health`; no HTTP route
//  * serves them any more. The answers are kept as plain functions.
//  */
//
// import { logger } from '@/utils/logger';
// import { readsAvailable } from './query';
//
// /** What `GET /api/sdk/version` answered. */
// export interface SdkVersionInfo {
//   readonly version: 'v3';
//   readonly versions: string[];
//   readonly service: 'xyne-spaces-api';
// }
//
// /** What `GET /api/sdk/health` answered: 200 `ok`, or 503 `degraded` with the reason. */
// export type SdkHealthReport =
//   | { readonly status: 'ok'; readonly reads: { readonly available: true } }
//   | { readonly status: 'degraded'; readonly reads: { readonly available: false; readonly reason: string } };
//
// /** The API versions this server speaks. */
// export function sdkVersionInfo(): SdkVersionInfo {
//   return { version: 'v3', versions: ['v3'], service: 'xyne-spaces-api' };
// }
//
// /** Whether reads can be served (see `readsAvailable`); `degraded` was answered with 503. */
// export function sdkHealthReport(): SdkHealthReport {
//   if (!readsAvailable()) {
//     return {
//       status: 'degraded',
//       reads: {
//         available: false,
//         reason:
//           'No read replica configured (DATABASE_READ_REPLICA_POOL_URL) and this is a production deployment, ' +
//           'which does not fall back to the primary pool.',
//       },
//     };
//   }
//   return { status: 'ok', reads: { available: true } };
// }
//
// /** The `[sdk] call` log line the service endpoints wrote (no user, no operation). */
// export function logSdkServiceCall(requestId: string, path: string, status: number, startedAt: number): void {
//   const payload = { requestId, method: 'GET', path, status, durationMs: Date.now() - startedAt };
//   if (status >= 500) logger.error('[sdk] call', payload);
//   else logger.info('[sdk] call', payload);
// }
