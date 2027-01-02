import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';

// ── The calls admin panel (/calls/admin) ──

const dateish = z.union([z.date(), z.string()]);

const userSummary = z.object({ id: z.string(), name: z.string().nullable(), email: z.string().nullable() });

const callRow = z.object({
  id: z.string(),
  externalId: z.string(),
  title: unreadableString().nullable(),
  type: z.string(),
  status: z.string(),
  owner: userSummary,
  startedAt: dateish,
  startsAt: dateish.nullable(),
  recurringSeriesId: z.string().nullable(),
  hasTranscript: z.boolean(),
  transcriptUnlinked: z.boolean(),
  summaryStatus: z.enum(['pending', 'ready', 'failed']).nullable(),
  allowedActions: z.array(z.string()),
});

const seriesRow = z.object({
  id: z.string(),
  title: unreadableString(),
  status: z.string(),
  organizer: userSummary,
  recurrenceRule: z.string(),
  timezone: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  nextInstance: z.object({ externalId: z.string(), startsAt: dateish.nullable() }).nullable(),
  allowedActions: z.array(z.string()),
});

// The handlers parse the body themselves (their 400 is `{ success: false, error }`),
// so these only name the fields. The lists are POSTs to keep `search` out of the URL.
const listPaging = {
  scope: z.unknown().optional(),
  limit: z.unknown().optional(),
  cursor: z.unknown().optional(),
  search: z.unknown().optional(),
  status: z.unknown().optional(),
};

const callId = z.object({ callId: z.string() });
const ok = z.object({ success: z.literal(true) });

/** `/calls/admin`: the calls admin panel. Key order is the mount order. */
export const callsAdmin = route('/admin', {
  listCalls: {
    method: 'POST',
    path: '/calls',
    body: z.object({
      ...listPaging,
      type: z.unknown().optional(),
      summaryStatus: z.unknown().optional(),
      hasTranscript: z.unknown().optional(),
    }),
    response: z.object({ success: z.literal(true), rows: z.array(callRow), nextCursor: z.string().nullable() }),
  },
  listSeries: {
    method: 'POST',
    path: '/series',
    body: z.object(listPaging),
    response: z.object({ success: z.literal(true), rows: z.array(seriesRow), nextCursor: z.string().nullable() }),
  },
  cancelSeries: {
    method: 'POST',
    path: '/series/:seriesId/cancel',
    params: z.object({ seriesId: z.string() }),
    response: z.object({ success: z.literal(true), cancelledCalls: z.number() }),
  },
  cancelCall: {
    method: 'POST',
    path: '/calls/:callId/cancel',
    params: callId,
    response: ok,
  },
  forceEnd: {
    method: 'POST',
    path: '/calls/:callId/force-end',
    params: callId,
    response: ok,
  },
  unlinkTranscript: {
    method: 'POST',
    path: '/calls/:callId/unlink-transcript',
    params: callId,
    response: ok,
  },
  reprocessTranscript: {
    method: 'POST',
    path: '/calls/:callId/reprocess-transcript',
    params: callId,
    response: ok,
  },
  /** Disabled (LLM): its controller is not mounted (`enabled: () => false`). */
  regenerateSummary: {
    method: 'POST',
    path: '/calls/:callId/regenerate-summary',
    params: callId,
    response: z.object({ success: z.literal(true), status: z.literal('pending') }),
  },
  changeOwner: {
    method: 'POST',
    path: '/calls/:callId/owner',
    params: callId,
    body: z.object({ newOwnerUserId: z.unknown().optional(), applyToSeries: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), transferredCallIds: z.array(z.string()), warning: z.string().nullable() }),
  },
  /** Multipart: `image` and `thumb` JPEGs. */
  uploadBackground: {
    method: 'POST',
    path: '/backgrounds',
    /** No text fields: the multipart form carries only the `image` and `thumb` files. */
    body: z.object({}),
    response: z.object({ success: z.literal(true), id: z.string() }),
  },
});
