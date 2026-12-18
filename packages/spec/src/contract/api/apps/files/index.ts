import { route } from '../../../../core/api-route.js';
import { unreadableFile } from '../../../../core/unreadable-file.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';

// ─── Xyne Apps files (/apps/files/...), bot token: uploads, a file's metadata and its download ──────
// Rules are the controllers' own (FilesController), moved here. The stored file name is sealed.

const timestamp = z.union([z.date(), z.string()]);

// ── A file's metadata, for a Xyne App (/apps/files/info/:attachmentId), bot token ──

/** `/apps/files`: file uploads, a file's metadata and its download for bots. Key order is the mount order. */
export const files = route('/files', {
  /**
   * Multipart: up to 10 `files` (the upload step), posted as a bot message in the channel
   * (channelId, else channelName, else conversationId) or in `conversationId`'s thread. `text`
   * (Slack format) and `markdownText` are read by the backend (mentions, BlockKit), so plain;
   * `metadata` is a JSON-encoded string. 201.
   */
  upload: {
    method: 'POST',
    path: '/filesUpload',
    body: z
      .object({
        channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
        channelName: z.string().min(1, 'Channel name is required').trim().optional(),
        text: z.string().trim().optional(),
        markdownText: z.string().optional(),
        metadata: z.string().optional(),
        conversationId: z.string().trim().optional(),
        files: unreadableFile(),
        thumbnails: unreadableFile(),
      })
      .refine((data) => !!data.channelId || !!data.channelName || !!data.conversationId, {
        message: 'Either channelId, channelName, or conversationId is required',
        path: ['channelId'],
      }),
    response: z.object({
      eventType: z.literal('FILE_UPLOADED'),
      conversationId: z.string(),
      messageId: z.string(),
      attachments: z.array(
        z.object({
          fileid: z.string(),
          /** The name this request uploaded (plain), not the sealed stored one. */
          originalFilename: z.string(),
          url: z.string(),
          size: z.number(),
          mimeType: z.string(),
        }),
      ),
    }),
  },
  info: {
    method: 'GET',
    path: '/info/:attachmentId',
    params: z.object({ attachmentId: z.string().min(1) }),
    response: z.object({
      id: z.string(),
      originalFilename: unreadableString(),
      mimetype: z.string(),
      size: z.number(),
      width: z.number().nullable(),
      height: z.number().nullable(),
      thumbnailUrl: z.string().nullable(),
      createdAt: timestamp,
      conversationId: z.string().nullable(),
    }),
  },
  /**
   * The file's bytes as a download (`download.<ext>`: the stored name is sealed). A transcript is
   * read from the transcription bucket. Refusals are JSON `{ error, code? }`.
   */
  download: {
    method: 'GET',
    path: '/download/:attachmentId',
    params: z.object({ attachmentId: z.string() }),
    response: z.never(),
    file: true,
  },
});
