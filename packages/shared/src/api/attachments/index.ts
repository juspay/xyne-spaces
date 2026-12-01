import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Attachment files (/attachments/...): dashboard login. ───────────────────────────────
// Reading an attachment's bytes: the stream (Range / 206 for players), the download and the
// thumbnail. Each answers a file; refusals are JSON `{ error, code? }`. The upload is not here.

const attachmentId = z.object({ attachmentId: z.string() });

/** `/attachments`: an attachment's file. Key order is the mount order. */
export const attachments = route('/attachments', {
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
