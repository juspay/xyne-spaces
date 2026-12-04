import { randomUUID } from 'node:crypto';
import { isPreconditionFailed, type UploadResult } from '@xyne/storage';
import { logger } from '../utils/logger';
import { attachmentObjectPath, isSafeRowId } from '../utils/attachmentObjectPath';
import { storageService } from './storage';

/**
 * Stores attachments as <rowId><ext> (utils/attachmentObjectPath). Writes are create-only; without
 * a usable row id, or when the name is taken, the legacy <timestamp>-<uuid>-<name> path is used.
 */

export type AttachmentNamingMode =
  | 'row_id' // stored as <rowId><ext>
  | 'no_row_id' // the caller had no row id for this file
  | 'fallback_exists'; // <rowId><ext> already existed: legacy name used

export type NamedUploadResult = UploadResult & { naming: AttachmentNamingMode };

export interface NamedUploadOptions {
  /** message_attachments row id; undefined = legacy name. */
  rowId?: string;
  filename: string;
  contentType: string;
  metadata?: Record<string, string>;
  scopeType: string;
  scopeId: string;
  thumb?: boolean;
}

/** New row id for a server-created attachment row (UUID, as clients use). */
export function newAttachmentId(): string {
  return randomUUID();
}

/** The row-id path, or why the legacy name is used. */
function namedPath(options: NamedUploadOptions): { path: string } | { mode: AttachmentNamingMode } {
  if (!isSafeRowId(options.rowId)) return { mode: 'no_row_id' };
  return {
    path: attachmentObjectPath({
      rowId: options.rowId,
      filename: options.filename,
      scopeType: options.scopeType,
      scopeId: options.scopeId,
      ...(options.thumb && { thumb: true }),
    }),
  };
}

function legacyOptions(options: NamedUploadOptions) {
  return {
    filename: options.filename,
    contentType: options.contentType,
    scopeType: options.scopeType,
    scopeId: options.scopeId,
    ...(options.metadata && { metadata: options.metadata }),
  };
}

function logNaming(mode: AttachmentNamingMode, options: NamedUploadOptions, path: string): void {
  // One line per stored attachment; count mode=fallback_* to monitor.
  const entry = { mode, rowId: options.rowId, thumb: options.thumb === true, path };
  if (mode === 'fallback_exists') logger.warn('[ATTACHMENT-NAMING] stored under legacy name', entry);
  else logger.info('[ATTACHMENT-NAMING] stored', entry);
}

/**
 * Streams an attachment under its row id. A stream can't be replayed, so the name is checked
 * before writing; if it's taken between the check and the write, the upload fails rather than
 * overwrite.
 */
export async function uploadAttachmentStream(
  stream: NodeJS.ReadableStream,
  options: NamedUploadOptions,
): Promise<NamedUploadResult> {
  const target = namedPath(options);
  if ('mode' in target) {        // no row id case
    const result = await storageService.uploadStream(stream, legacyOptions(options));
    logNaming(target.mode, options, result.path);
    return { ...result, naming: target.mode };
  }

  if (await storageService.fileExists(target.path)) {
    const result = await storageService.uploadStream(stream, legacyOptions(options));  // if some file is already saved at that place (near to impossible just precationary?)
    logNaming('fallback_exists', options, result.path);
    return { ...result, naming: 'fallback_exists' };
  }

  try {
    const result = await storageService.uploadStreamToPath(stream, {
      path: target.path,
      contentType: options.contentType,
      ifNotExists: true,
      ...(options.metadata && { metadata: options.metadata }),
    });
    logNaming('row_id', options, result.path);
    return { ...result, naming: 'row_id' };
  } catch (error) {
    if (isPreconditionFailed(error)) {
      logger.error('[ATTACHMENT-NAMING] object name taken during upload; upload refused', {
        rowId: options.rowId,
        path: target.path,
      });
      throw new Error(`attachment object ${target.path} was created concurrently; retry the upload`);
    }
    throw error;
  }
}

/** Stores an in-memory attachment under its row id; a taken name falls back to the legacy name. */
export async function uploadAttachmentBuffer(
  buffer: Buffer,
  options: NamedUploadOptions,
): Promise<NamedUploadResult> {
  const target = namedPath(options);
  if ('mode' in target) {
    const result = await storageService.uploadFile(buffer, legacyOptions(options));
    logNaming(target.mode, options, result.path);
    return { ...result, naming: target.mode };
  }

  try {
    const result = await storageService.uploadFileV2(buffer, {
      path: target.path,
      contentType: options.contentType,
      ifNotExists: true,
      ...(options.metadata && { metadata: options.metadata }),
    });
    logNaming('row_id', options, result.path);
    return { ...result, naming: 'row_id' };
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
    // Name taken: keep the existing object, store this one under a legacy name.
    const result = await storageService.uploadFile(buffer, legacyOptions(options));
    logNaming('fallback_exists', options, result.path);
    return { ...result, naming: 'fallback_exists' };
  }
}
