import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── WhatsApp migration (/migration/whatsapp/...). TICKET-MIGRATION admins. ──
// Earlier WhatsApp chat imports: their sources, job status and purge. Sources and job records
// are the migration services' own objects, passed through. Preview, execute and the bulk routes
// stay on the Express router (migration/whatsapp): they take and parse the chat archives.

/** `/migration/whatsapp`. Key order is the mount order. */
export const whatsapp = route('/whatsapp', {
  /** Earlier imports into a channel. */
  sources: {
    method: 'GET',
    path: '/sources',
    query: z.object({ targetChannelId: z.string().optional() }),
    response: z.object({ success: z.literal(true), data: z.array(serviceObject) }),
  },
  status: {
    method: 'GET',
    path: '/status/:jobId',
    params: jobIdParams,
    response: z.object({ success: z.literal(true), data: serviceObject }),
  },
  /** Removes an earlier import from a channel (a dry run unless `dryRun: false`). */
  purge: {
    method: 'POST',
    path: '/purge',
    body: openBody,
    response: z.object({ success: z.literal(true), data: serviceObject }),
  },
});
