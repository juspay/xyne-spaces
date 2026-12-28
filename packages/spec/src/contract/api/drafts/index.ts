import { route } from '../../../core/api-route.js';
import { unreadableFile } from '../../../core/unreadable-file.js';
import { z } from 'zod';

// ─── Draft messages (/drafts/...): dashboard login. ─────────────────────────────────────
// The files of a draft message (multipart). The fields are open here (each `unknown`): the
// controller checks them itself, in the order it always has, with its own answers.

/** One file's outcome: its url once stored, or the error that stopped it. */
const uploadedAttachment = z.object({
  attachmentId: z.string(),
  fileUrl: z.string().optional(),
  success: z.boolean(),
  error: z.string().optional(),
});

/** `/drafts`: draft attachments. Key order is the mount order. */
export const drafts = route('/drafts', {
  /**
   * Files (multipart `files`, with optional `thumbnails`) for draft `draftMessageId` in channel
   * `channelId` (and `conversationId`), stored under the attachment rows `attachmentIds` (a JSON
   * array, one per file) the client's mutator created; `fileMetadata` is a JSON array of per-file
   * sizes and thumbnail flags (`width`/`height`: the legacy single-file size). Answers 500 with
   * the same body when any file failed.
   */
  attachmentsUpload: {
    method: 'POST',
    path: '/attachments/upload',
    body: z.object({
      attachmentIds: z.unknown().optional(),
      channelId: z.unknown().optional(),
      conversationId: z.unknown().optional(),
      draftMessageId: z.unknown().optional(),
      width: z.unknown().optional(),
      height: z.unknown().optional(),
      fileMetadata: z.unknown().optional(),
      files: unreadableFile(),
      thumbnails: unreadableFile(),
    }),
    response: z.object({
      success: z.boolean(),
      uploadedAttachments: z.array(uploadedAttachment),
      totalCount: z.number(),
      successCount: z.number(),
      failureCount: z.number(),
    }),
  },
});
