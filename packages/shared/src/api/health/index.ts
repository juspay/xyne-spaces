import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/health`: liveness, readiness and diagnostics. Key order is the mount order. */
export const health = route('/health', {
  // Health. The public ones (Kubernetes probes) answer a status word only; `details` needs a login.
  health: { method: 'GET', path: '', response: z.object({ success: z.literal(true), data: z.object({ status: z.enum(['OK', 'DEGRADED']), timestamp: z.string() }), timestamp: z.string() }) },
  details: { method: 'GET', path: '/details', response: z.object({
      success: z.literal(true),
      data: z.object({
        status: z.enum(['OK', 'DEGRADED']),
        timestamp: z.string(),
        uptime: z.number(),
        version: z.string(),
        environment: z.string(),
        memory: z.object({ used: z.number(), total: z.number() }),
        database: z.object({ status: z.string(), connected: z.boolean() }),
        commonDatabase: z.object({ status: z.string(), connected: z.boolean() }),
      }),
      timestamp: z.string(),
    }) },
  readiness: { method: 'GET', path: '/readiness', response: z.object({ success: z.literal(true), data: z.object({ status: z.literal('ready') }), timestamp: z.string() }) },
  liveness: { method: 'GET', path: '/liveness', response: z.object({ success: z.literal(true), data: z.object({ status: z.literal('alive') }), timestamp: z.string() }) },
});
