import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/**
 * What zero-cache (and the fallback client) sends and gets back: Zero's own push and query
 * protocol, passed to the Zero server handlers as sent and answered as they return it.
 */
const zeroBody = z.unknown();
const zeroAnswer = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]);
/** zero-cache's query string (`schema`, `appID`), passed on to the Zero server handlers. */
const zeroQuery = z.record(z.string(), z.unknown());

/** `/zero`: Zero's push and query endpoints, and its fallback config. Key order is the mount order. */
export const zero = route('/zero', {
  /** Zero's mutation push (zero-cache's mutate URL). 429 when rate limited. */
  push: { method: 'POST', path: '/push', query: zeroQuery, body: zeroBody, response: zeroAnswer },
  /** Zero's query transform (zero-cache's query URL). 429 when rate limited. */
  query: { method: 'POST', path: '/query', query: zeroQuery, body: zeroBody, response: zeroAnswer },
  /** A mutation run directly while Zero is in fallback mode; 403 when fallback disallows mutations. */
  pushFallback: { method: 'POST', path: '/push-fallback', query: zeroQuery, body: zeroBody, response: zeroAnswer },
  /** Queries answered directly while Zero is in fallback mode. */
  queryFallback: { method: 'POST', path: '/query-fallback', query: zeroQuery, body: zeroBody, response: zeroAnswer },
  // Zero's fallback switch. Reading needs a login; changing it needs the admin check.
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
