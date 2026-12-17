import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, commaList } from '../../claw-query.js';
import { unreadableString } from '../../../../core/unreadable-string.js';

// ── Emails for Claw (/email/claw), app login: the desk email reads of Claw's tools ──
// An email's subject and body are sealed (answered as `unreadableString()`, converted to Claw's key);
// addresses are plain.

/** An email as the Claw routes answer it; `createdAt` an ISO string. */
const emailRow = z.object({
  id: z.string(),
  type: z.string(),
  subject: unreadableString(),
  body: unreadableString(),
  from: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  conversationId: z.string(),
  channelId: z.string(),
  createdAt: z.string(),
});

/** `/email/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /** Where the emails of `ids` (up to 200) live: their conversation and channel. Ids the caller cannot see are left out. */
  meta: {
    method: 'GET',
    path: '/meta',
    query: z.object({ ids: commaList(200) }),
    response: z.object({
      emails: z.array(z.object({ id: z.string(), conversationId: z.string(), channelId: z.string() })),
    }),
  },
  /** A conversation's emails (a desk ticket's thread), oldest first (`order=desc`: newest first); `limit` 1-500 (default 100), `offset`. */
  byConversation: {
    method: 'GET',
    path: '/by-conversation/:conversationId',
    params: z.object({ conversationId: z.string().min(1) }),
    query: z.object({
      order: z.enum(['asc', 'desc']).default('asc'),
      ...clawPage(),
    }),
    response: z.object({ emails: z.array(emailRow) }),
  },
});
