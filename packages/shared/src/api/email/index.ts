import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Email attachment uploads (/email/...): dashboard login. ─────────────────────────────
// Multipart `files` (up to 10, 25MB each) staged for a reply or a new outbound email, with the
// channel's provider (Zoho ids, or staged MessageAttachment ids). Sending, compose and the
// contact lookups are not here.

/** The ids of the staged files, and the files that failed (only when some did). */
const uploaded = z.object({
  success: z.literal(true),
  attachmentIds: z.array(z.string()),
  failures: z.array(z.object({ filename: z.string(), error: z.string() })).optional(),
});

/** `/email`: email attachment uploads. Key order is the mount order. */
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
});
