import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { sdkAuthSso } from './auth-sso/index.js';

// The SDK's REST surface (mounted only when the SDK is enabled). Everything under /sdk/v3 is the
// SDK API's own table (contract/sdk-api: its operation endpoints, its own routes, the Claw relay)
// and the product routes it shares, served by the SDK dispatcher behind the SDK's own login
// (authenticateSdk). The retired versions' endpoints are in ./retired.

/** `/sdk`: the typed part of the SDK's REST surface. */
export const sdk = route('/sdk', {
  authSso: sdkAuthSso,
  /**
   * Whether the API can serve reads (no login). 200 when it can; when it cannot (no read replica
   * in production) 503 `{ status: 'degraded', reads: { available: false, reason } }`.
   */
  health: {
    method: 'GET',
    path: '/health',
    response: z.object({ status: z.literal('ok'), reads: z.object({ available: z.literal(true) }) }),
  },
  /** The API versions this server speaks (no login). */
  version: {
    method: 'GET',
    path: '/version',
    response: z.object({ version: z.literal('v3'), versions: z.array(z.string()), service: z.literal('xyne-spaces-api') }),
  },
});
