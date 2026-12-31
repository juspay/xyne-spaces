import { isAttachmentUploaded } from '@xyne/shared/zero/mutators';

import type { ComposerAttachment } from '../input-composer.types';

export type ZeroDraftAttachment = {
  id: string;
  originalFilename: string;
  mimetype: string;
  size: number;
  width?: number | null;
  height?: number | null;
  url?: string | null;
  thumbnailUrl?: string | null;
  isDeleted?: boolean | null;
  uploadStatus?: string | null;
};

export const zeroDraftAttachmentsToComposerAttachments = (
  rows: readonly ZeroDraftAttachment[] | null | undefined,
): ComposerAttachment[] =>
  (rows ?? [])
    .filter(row => !row.isDeleted)
    .map(row => ({
      attachmentId: row.id,
      originalFilename: row.originalFilename,
      mimetype: row.mimetype,
      size: row.size,
      ...(typeof row.width === 'number' && row.width > 0 ? { width: row.width } : {}),
      ...(typeof row.height === 'number' && row.height > 0 ? { height: row.height } : {}),
      localUri: '',
      source: 'file',
      // The row exists from the moment a file is picked. If its upload was cut off, the message
      // would be sent without the file.
      status: isAttachmentUploaded({ url: row.url ?? '', uploadStatus: row.uploadStatus ?? null })
        ? 'uploaded'
        : 'failed',
    }));
