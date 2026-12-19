import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// ─── Link previews (/link-preview): dashboard login. ────────────────────────────────────────

/**
 * An external page's metadata (Open Graph, Twitter cards, meta tags). Read from the page fetched
 * through the egress gateway, so each field is sealed, for the browser alone.
 */
const metadata = z.object({
  type: z.literal('external').optional(),
  url: z.string(),
  title: unreadableString().optional(),
  description: unreadableString().optional(),
  siteName: unreadableString().optional(),
  image: unreadableString().optional(),
  favicon: unreadableString().optional(),
});

/** A file attached to a linked internal message. */
const internalAttachment = z.object({
  id: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  storageProvider: z.string(),
  originalFilename: z.string(),
  mimetype: z.string(),
  size: z.number(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  uploadedByUserId: z.string(),
  createdAt: z.number(),
  url: z.string(),
  createdBy: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  conversationId: z.string().nullable().optional(),
  thumbnailUrl: z.string().nullable().optional(),
});

/** A link to a message in this workspace (services/linkPreviewService.ts InternalMessageLinkMetadata). */
const internalMessage = z.object({
  type: z.literal('internal_message'),
  url: z.string(),
  messageId: z.string(),
  channelId: z.string(),
  channelName: z.string(),
  channelScopeType: z.string().optional(),
  senderId: z.string(),
  senderName: z.string(),
  senderAvatar: z.string().optional(),
  content: z.string(),
  timestamp: z.string(),
  replyCount: z.number().optional(),
  isDeleted: z.boolean().optional(),
  hasAttachment: z.boolean().optional(),
  attachments: z.array(internalAttachment).optional(),
  nestedLinkPreview: z.record(z.string(), z.unknown()).optional(),
  ticket: z.record(z.string(), z.unknown()).optional(),
});

/** `/link-preview`: a URL's preview metadata. */
export const linkPreview = route('/link-preview', {
  /** The handler checks `url` itself (400 `{ success: false, error }`). */
  fetch: {
    method: 'POST',
    path: '',
    body: z.object({ url: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), data: z.union([internalMessage, metadata]) }),
  },
});
