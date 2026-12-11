import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// The retired SDK API versions: v1 (@xyne/spaces-sdk 0.1.x) and v2 (0.2.x, and @xyne/spaces-mcp
// 0.1.x and 0.2.0), which predate transit encryption. Their operation endpoints, where every one of
// those clients sends its calls, answer 503 `unavailable` (reason `api_version_retired`) in the
// SDK's error envelope, naming the upgrade, whether or not the SDK API is enabled and with any
// session or none. Their other addresses are unknown addresses (404).

const retired = { method: 'POST', response: z.never() } as const;

/** `/sdk/v1`, `/sdk/v2`: the retired versions' operation endpoints (no login). */
export const sdkRetired = route('/sdk', {
  v1Query: { ...retired, path: '/v1/query' },
  v1Mutate: { ...retired, path: '/v1/mutate' },
  v2Query: { ...retired, path: '/v2/query' },
  v2Mutate: { ...retired, path: '/v2/mutate' },
});
