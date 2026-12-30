import { logger } from '../utils/logger';
import { decodeUploadFilename } from '../utils/filename';
import { isHeicBuffer } from '@xyne/shared';
import { type UnreadableString } from '@xyne/spec';
import { heicRenditionQueue } from '../queues/heicRenditionQueue';
import { videoRenditionQueue } from '../queues/videoRenditionQueue';
import { config } from '../config/env';
import { randomUUID } from 'node:crypto';
import { uploadAttachmentBuffer } from './attachmentNaming';

export interface UploadedFileResult {
  /** Row id the file is stored under; create (or update) the row with it. */
  attachmentId?: string;
  /** Sealed when copied from a stored attachment (originalFilename); stored as it is. */
  originalName: string | UnreadableString;
  fileName: string | UnreadableString;
  fileSize: number;
  mimeType: string;
  fileUrl: string;
  thumbnailUrl?: string;
  width?: number; // Width in pixels (for images/videos)
  height?: number; // Height in pixels (for images/videos)
  metadata?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface FileMetadata {
  fileIndex: number;
  hasThumbnail: boolean;
  thumbnailIndex?: number;
  width?: number; // Width in pixels (from frontend)
  height?: number; // Height in pixels (from frontend)
  duration?: number; // Duration in seconds (for videos, from frontend)
}

export interface UploadFilesOptions {
  /** Existing row ids by file index; missing entries get a new id. */
  rowIds?: Array<string | undefined>;
}

function getExistingStoragePath(file: Express.Multer.File): string | undefined {
  if (typeof file.path === 'string' && file.path.startsWith('attachments/')) {
    return file.path;
  }
  return undefined;
}

/**
 * Queues the renditions of attachment rows just saved (call it once the row is written: a rendition job is for its
 * attachment's row, and one queued before the row exists is refused). HEIC images get their WebP renditions; videos
 * their compatible rendition when VIDEO_RENDITION_ON_UPLOAD is on, else on the first /stream?variant=compat request.
 * A row with no id is left to its first read, which makes the rendition then.
 */
export function enqueueRenditions(attachments: ReadonlyArray<{ id?: string; url: string; mimetype: string }>): void {
  for (const { id, url, mimetype } of attachments) {
    if (!id) continue;
    if (mimetype === 'image/heic') {
      void heicRenditionQueue.enqueueRenditions({ storagePath: url, attachmentId: id });
    }
    if (config.videoRenditionOnUpload && mimetype.startsWith('video/')) {
      void videoRenditionQueue.enqueue({ storagePath: url, attachmentId: id });
    }
  }
}

/**
 * Upload files to GCS without creating database records
 * This function only handles file upload and returns file information
 * @param files - Array of files to upload
 * @param thumbnailFiles - Optional array of thumbnail files (matched by metadata mapping)
 * @param fileMetadata - Optional metadata mapping files to their thumbnails
 * @param options - Optional row ids to store the files under
 */
export async function uploadFiles(
  files: Express.Multer.File[],
  thumbnailFiles?: Express.Multer.File[],
  fileMetadata?: FileMetadata[],
  options: UploadFilesOptions = {},
): Promise<UploadedFileResult[]> {
  logger.info(`Processing ${files.length} files for upload`);

  // Pre-build metadata map for O(1) lookups instead of O(n) for each file
  const metadataMap = new Map<number, FileMetadata>();
  if (fileMetadata) {
    for (const meta of fileMetadata) {
      metadataMap.set(meta.fileIndex, meta);
    }
  }

  const uploadPromises = files.map(async (file, fileIndex): Promise<UploadedFileResult> => {
    try {
      // Repair multipart latin1 mojibake at upload time so the stored name is correct (chat + search).
      // Deliberately write-path only: new uploads are fixed; existing rows stay untouched (no backfill).
      const decodedName = decodeUploadFilename(file.originalname);
      const existingStoragePath = getExistingStoragePath(file);
      let filePath = existingStoragePath;
      let fileSize = file.size;
      // Streamed files carry their row id; otherwise the caller's, or a new one.
      const attachmentId: string | undefined = existingStoragePath
        ? file.attachmentId
        : options.rowIds?.[fileIndex] ?? randomUUID();
      // The caller's values in a log line: on one line, so a newline in them cannot forge another entry.
      const loggedId = String(attachmentId).replace(/[\r\n]/g, ' ');

      // The multipart Content-Type is the browser's extension-based guess —
      // wrong for HEIC on Chrome/Linux (application/octet-stream) and for
      // renamed files (.jpg carrying HEIC bytes). The buffer is in hand here,
      // so the ftyp brand is the truth: correcting it at ingestion makes every
      // downstream isHeicAttachment decision (renditions, chips, deletion
      // sweeps) operate on reality instead of the guess.
      const effectiveMimeType = isHeicBuffer(file.buffer)
        ? 'image/heic'
        : file.mimetype || 'application/octet-stream';

      if (!filePath) {
        if (!file.buffer || file.buffer.length === 0) {
          throw new Error(`No file content found for attachment ${attachmentId}`);
        }

        // Named after the row; the original filename stays on the row only (as after the migration).
        const storageResult = await uploadAttachmentBuffer(file.buffer, {
          rowId: attachmentId,
          filename: decodedName,
          contentType: effectiveMimeType,
          metadata: { uploadedAt: new Date().toISOString() },
          scopeType: 'CONVERSATION',
          scopeId: 'temp',
        });

        filePath = storageResult.path;
        fileSize = storageResult.size;
      }

      if (!filePath) {
        throw new Error(`Storage path missing after upload for attachment ${attachmentId}`);
      }

      // Handle thumbnail for video and document files (frontend-generated)
      let thumbnailUrl: string | undefined;
      const fileMimeType = effectiveMimeType;
      const isVideo = fileMimeType.startsWith('video/');
      const isDocument = [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/csv',
        'text/comma-separated-values',
      ].includes(fileMimeType);
      if ((isVideo || isDocument) && metadataMap.size > 0 && thumbnailFiles) {
        // Get metadata for this file using O(1) map lookup
        const metadata = metadataMap.get(fileIndex);

        if (metadata?.hasThumbnail && metadata.thumbnailIndex !== undefined) {
          // Get the thumbnail using the explicit index from metadata
          const frontendThumbnail = thumbnailFiles[metadata.thumbnailIndex];

          if (frontendThumbnail) {
            try {
              logger.info(`Using frontend-generated thumbnail (index ${Number(metadata.thumbnailIndex)}) for attachment ${loggedId}`);

              const existingThumbnailPath = getExistingStoragePath(frontendThumbnail);
              if (existingThumbnailPath) {
                thumbnailUrl = existingThumbnailPath;
              } else if (frontendThumbnail.buffer && frontendThumbnail.buffer.length > 0) {
                const thumbnailFilename = `${file.originalname}_thumb.jpg`;
                const thumbnailUpload = await uploadAttachmentBuffer(frontendThumbnail.buffer, {
                  rowId: attachmentId,
                  thumb: true,
                  filename: thumbnailFilename,
                  contentType: frontendThumbnail.mimetype || 'image/jpeg',
                  metadata: { uploadedAt: new Date().toISOString(), isThumbnail: 'true' },
                  scopeType: 'CONVERSATION',
                  scopeId: 'temp',
                });
                thumbnailUrl = thumbnailUpload.path;
              } else {
                logger.warn(`Thumbnail file has no stream/buffer for attachment ${loggedId}`);
              }

              if (thumbnailUrl) {
                logger.info(`Frontend thumbnail uploaded successfully for attachment ${loggedId}`);
              }
            } catch (error) {
              logger.error(`Failed to upload frontend thumbnail for attachment ${loggedId}:`, error);
              // Continue without thumbnail
            }
          } else {
            logger.warn(`Thumbnail index ${Number(metadata.thumbnailIndex)} not found in thumbnailFiles array for attachment ${loggedId}`);
          }
        } else if (metadata && !metadata.hasThumbnail) {
          logger.info(`No thumbnail expected for attachment ${loggedId} (per metadata)`);
        } else {
          logger.warn(`No metadata found for file at index ${fileIndex} (attachment ${loggedId})`);
        }
      }

      // Get dimensions from metadata (sent by frontend for images/videos)
      const metadata = metadataMap.get(fileIndex);
      const width = metadata?.width;
      const height = metadata?.height;
      
      const uploadedFile: UploadedFileResult = {
        ...(attachmentId && { attachmentId }),
        originalName: decodedName,
        fileName: decodedName,
        fileSize: fileSize || file.size,
        mimeType: fileMimeType,
        fileUrl: filePath,
        thumbnailUrl,
        width,
        height,
        metadata: {
          uploadedAt: new Date().toISOString(),
          originalSize: file.size,
          gcsPath: filePath,
          proxied: !!existingStoragePath,
          ...(thumbnailUrl && { thumbnailGenerated: true }),
          ...(metadata?.duration && { duration: metadata.duration }),
        }
      };

      logger.info('File uploaded successfully', {
        attachmentId,
        size: uploadedFile.fileSize,
        mimeType: fileMimeType,
      });
      return uploadedFile;
      
    } catch (error) {
      logger.error(`Error uploading file at index ${fileIndex} (${file.size} bytes, ${String(file.mimetype).replace(/[\r\n]/g, ' ')}):`, error);
      throw error;
    }
  });

  try {
    const results = await Promise.all(uploadPromises);
    logger.info(`Successfully uploaded ${results.length} files to GCS`);
    return results;
  } catch (error) {
    logger.error('Error in uploadFiles batch processing:', error);
    throw error;
  }
}
