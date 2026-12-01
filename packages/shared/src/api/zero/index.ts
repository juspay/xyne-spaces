import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/zero`: Zero's fallback config. Key order is the mount order. */
export const zero = route('/zero', {
  // Zero's fallback switch. Reading needs a login; changing it needs the admin check. Push and query stay untyped.
  fallbackConfig: { method: 'GET', path: '/fallback-config', response: z.object({ fallbackEnabled: z.boolean(), allowMutations: z.boolean(), pollIntervalMs: z.number() }) },
  fallbackConfigSet: {
    method: 'POST',
    path: '/fallback-config',
    body: z.object({
      fallbackEnabled: z.boolean(),
      allowMutations: z.boolean(),
      pollIntervalMs: z.number().min(7000, 'pollIntervalMs must be a number greater than or equal to 7000').optional(),
    }),
    response: z.object({ success: z.literal(true), fallbackEnabled: z.boolean(), allowMutations: z.boolean(), pollIntervalMs: z.number().optional() }),
  },
});
