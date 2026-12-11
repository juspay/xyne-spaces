import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { sdkAuthSso } from './auth-sso/index.js';

// The SDK's REST surface (mounted only when the SDK is enabled). The SDK's own operation
// endpoints (/v3/query, /v3/mutate, /v3/encryption-rules) and its direct routes stay on the
// SDK router (api/sdk): they log in with the SDK's own login (authenticateSdk).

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
