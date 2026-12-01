import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Gmail watch renewal (/admin/gmail-watch-renewal). ──

/** `/admin/gmail-watch-renewal`: a manual Gmail watch renewal run. Key order is the mount order. */
export const gmailWatchRenewal = route('/gmail-watch-renewal', {
  /** Queues a renewal run now; answers 202. */
  trigger: {
    method: 'POST',
    path: '',
    response: z.object({ success: z.literal(true), message: z.string(), timestamp: z.string() }),
  },
});
