import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// Lotus CAC config (dashboard login): the query string is the lookup dimensions, passed on as sent.
const dimensions = z.record(z.string(), z.unknown());

/** `/lotus-config`: Lotus CAC config for the caller. Key order is the mount order. */
export const lotusConfig = route('/lotus-config', {
  list: { method: 'GET', path: '', query: dimensions, response: z.object({ configs: z.record(z.string(), z.unknown()) }) },
  get: {
    method: 'GET',
    path: '/:key',
    params: z.object({ key: z.string().min(1, 'Config key is required') }),
    query: dimensions,
    response: z.object({ key: z.string(), config: z.unknown() }),
  },
});
