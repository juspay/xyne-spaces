import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { clawPage, commaList } from '../../claw-query.js';

// ── Attachments for Claw (/attachments/claw), app login ──
// An attachment's details (its bytes are read through the download routes), with the caller's
// attachment ACL and workspace. Deleted attachments never match. `originalFilename` is sealed:
// through the transit proxy it goes out re-encrypted for the caller.

/** An attachment as Claw reads it. */
const attachment = z.object({
  id: z.string(),
  /** CHAT (entityId is the message), TICKET, EMAIL, … */
  entityType: z.string(),
  entityId: z.string(),
  conversationId: z.string().nullable(),
  /** Sealed (MessageAttachment.originalFilename). */
  originalFilename: unreadableString(),
  mimetype: z.string(),
  size: z.number(),
  uploadedByUserId: z.string(),
  createdAt: z.string(),
});

/** `/attachments/claw`. Key order is the mount order: the list before `/:attachmentId`. */
export const claw = route('/claw', {
  /**
   * One page of the attachments matching any of: thread `conversationId` (rows stamped with it, and
   * rows on its messages, as older rows lack the stamp), `entityId`, `ids`; by time (`sort`).
   * `total` counts every match.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      conversationId: z.string().min(1).max(64).optional(),
      /** Attachments of these entities (message, ticket or email ids). */
      entityId: commaList(100).optional(),
      ids: commaList(100).optional(),
      sort: z.enum(['asc', 'desc']).default('asc'),
      ...clawPage(500, 100, 10_000),
    }),
    response: z.object({ attachments: z.array(attachment), total: z.number() }),
  },
  /** One attachment; 404 when it is deleted or the caller cannot read it. */
  get: {
    method: 'GET',
    path: '/:attachmentId',
    params: z.object({ attachmentId: z.string().min(1) }),
    response: attachment,
  },
});
