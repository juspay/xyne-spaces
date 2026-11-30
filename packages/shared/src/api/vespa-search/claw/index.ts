import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── cmd+K search for the Claw MCP (/vespaSearch/claw) ──
// Only the intent classifier is moved: search itself carries content (gateway) and /schema
// answers text/plain, which a typed route cannot send.

/** `/vespaSearch/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  intent: {
    method: 'GET',
    path: '/intent',
    // The messages of the Joi schema it replaces (queryIntentQuerySchema).
    query: z.object({
      q: z
        .string({ error: 'Query parameter "q" is required' })
        .trim()
        .min(1, 'Query parameter "q" cannot be empty')
        .max(500, 'Query cannot exceed 500 characters'),
    }),
    // `data` is null when there is no verdict (feature off, clearly lexical, classifier failed).
    response: z.object({
      success: z.literal(true),
      data: z.object({ mode: z.enum(['lexical', 'ai']), pAI: z.number() }).nullable(),
    }),
  },
});
