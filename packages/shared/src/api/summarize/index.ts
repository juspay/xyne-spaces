import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Summaries (/summarize/...): dashboard login. ───────────────────────────────────────
// Server-sent events (`stream: true`): the summary as it is written, then `end`. Refusals before
// the stream starts are JSON `{ error }`.

/** `/summarize`: a desk email thread's summary. Key order is the mount order. */
export const summarize = route('/summarize', {
  /** A desk email thread's summary; `regenerate=true` skips the cached one. */
  emailThread: {
    method: 'GET',
    path: '/email-thread/:conversationId',
    params: z.object({ conversationId: z.string().min(1) }),
    query: z.object({ regenerate: z.string().optional() }),
    response: z.never(),
    stream: true,
  },
});
