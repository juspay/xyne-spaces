import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Email attachment uploads (/email/...): dashboard login. ─────────────────────────────
// Multipart `files` (up to 10, 25MB each) staged for a reply or a new outbound email, with the
// channel's provider (Zoho ids, or staged MessageAttachment ids); and demerge. Sending, compose
// and the contact lookups are not here.

/** The ids of the staged files, and the files that failed (only when some did). */
const uploaded = z.object({
  success: z.literal(true),
  attachmentIds: z.array(z.string()),
  failures: z.array(z.object({ filename: z.string(), error: z.string() })).optional(),
});

/** A ticket a demerge touched. */
const ticketRef = z.object({ ticketId: z.string(), xyneId: z.string(), conversationId: z.string() });

/** `/email`: email attachment uploads and demerge. Key order is the mount order. */
export const email = route('/email', {
  /** Attachments for a reply in a conversation. */
  uploadAttachments: {
    method: 'POST',
    path: '/:conversationId/upload-attachments',
    params: z.object({ conversationId: z.string() }),
    response: uploaded,
  },
  /** Attachments for a new email in a channel (no conversation yet). */
  uploadComposeAttachments: {
    method: 'POST',
    path: '/channels/:channelId/upload-attachments',
    params: z.object({ channelId: z.string() }),
    response: uploaded,
  },
  /**
   * Moves an auto-merged email's provider-thread group out of its ticket into a new ticket.
   * The handler checks `emailId` itself (400 `{ error: 'Email ID is required' }`).
   */
  demerge: {
    method: 'POST',
    path: '/demerge',
    body: z.object({ emailId: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      oldTicket: ticketRef,
      newTicket: ticketRef,
      demergedEmailId: z.string(),
      emailsMoved: z.number(),
      splitThreadId: z.string(),
    }),
  },
});
