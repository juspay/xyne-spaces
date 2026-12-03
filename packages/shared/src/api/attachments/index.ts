import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';

// ─── Attachment files (/attachments/...): dashboard login. ───────────────────────────────
// Reading an attachment's bytes: the stream (Range / 206 for players), the download and the
// thumbnail. Each answers a file; refusals are JSON `{ error, code? }`. And the upload of files
// for an entity (multipart).

const attachmentId = z.object({ attachmentId: z.string() });

/** `/attachments`: an attachment's file, and the upload. Key order is the mount order. */
export const attachments = route('/attachments', {
  /**
   * Files (multipart field `files`) attached to entity `entityId` of `entityType` (IMPACT,
   * FORM_ENTITY_VALUE or SDLC_HUB; a hub file may be filed under `sdlcParentType` /
   * `sdlcParentId` in track `sdlcTrackId`); `fileMetadata` is a JSON array of per-file sizes.
   * The controller checks the fields itself, with its own answers.
   */
  upload: {
    method: 'POST',
    path: '/upload',
    body: z.object({
      entityId: z.unknown().optional(),
      entityType: z.unknown().optional(),
      fileMetadata: z.unknown().optional(),
      sdlcParentType: z.unknown().optional(),
      sdlcParentId: z.unknown().optional(),
      sdlcTrackId: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      count: z.number(),
      attachments: z.array(
        z.object({
          id: z.string(),
          /** Sealed (MessageAttachment.originalFilename): opened as the answer goes out. */
          originalFilename: unreadableString(),
          mimetype: z.string(),
          size: z.number(),
          url: z.string(),
          thumbnailUrl: z.string().nullable(),
        }),
      ),
    }),
  },
  /** The file (or `?variant=compat`'s H.264 rendition), whole or the `Range` asked for (206). */
  stream: {
    method: 'GET',
    path: '/:attachmentId/stream',
    params: attachmentId,
    query: z.object({ variant: z.unknown().optional() }),
    response: z.never(),
    file: true,
  },
  /** The file as a download (`?format=webp` for a HEIC's WebP rendition). */
  download: {
    method: 'GET',
    path: '/:attachmentId/download',
    params: attachmentId,
    query: z.object({ format: z.unknown().optional() }),
    response: z.never(),
    file: true,
  },
  /** The attachment's thumbnail image. */
  thumbnail: {
    method: 'GET',
    path: '/:attachmentId/thumbnail',
    params: attachmentId,
    response: z.never(),
    file: true,
  },
});
