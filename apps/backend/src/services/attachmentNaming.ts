import { isPreconditionFailed, type UploadResult } from '@xyne/storage';
import { logger } from '../utils/logger';
import { attachmentObjectPath, isSafeRowId } from '../utils/attachmentObjectPath';
import { storageService } from './storage';

/**
 * Stores attachments as <rowId><ext> (utils/attachmentObjectPath), create-only. Without a usable
 * row id, the legacy <timestamp>-<uuid>-<name> path is used.
 */

export interface NamedUploadOptions {
  /** message_attachments row id; undefined = legacy name. */
  rowId?: string;
  filename: string;
  contentType: string;
  metadata?: Record<string, string>;
  scopeType: string;
  scopeId: string;
  thumb?: boolean;
  /**
   * Check the name is free before streaming; if taken, use the legacy name. For client-supplied
   * ids, which a retry can reuse after a failed upload left <rowId><ext> behind.
   */
  checkExisting?: boolean;
}

/** The row-id path, or undefined when the row id is missing or unsafe. */
function namedPath(options: NamedUploadOptions): string | undefined {
  if (!isSafeRowId(options.rowId)) return undefined;
  return attachmentObjectPath({
    rowId: options.rowId,
    filename: options.filename,
    scopeType: options.scopeType,
    scopeId: options.scopeId,
    ...(options.thumb && { thumb: true }),
  });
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

function logStored(mode: 'row_id' | 'no_row_id' | 'name_taken', options: NamedUploadOptions, path: string): void {
  const entry = { mode, rowId: options.rowId, thumb: options.thumb === true, path };
  if (mode === 'name_taken') logger.warn('[ATTACHMENT-NAMING] stored under legacy name', entry);
  else logger.info('[ATTACHMENT-NAMING] stored', entry);
}

/**
 * Streams an attachment under its row id. A stream can't be replayed, so a taken name fails the
 * upload unless `checkExisting` caught it first.
 */
export async function uploadAttachmentStream(
  stream: NodeJS.ReadableStream,
  options: NamedUploadOptions,
): Promise<UploadResult> {
  const path = namedPath(options);
  if (!path) {
    const result = await storageService.uploadStream(stream, legacyOptions(options));
    logStored('no_row_id', options, result.path);
    return result;
  }

  if (options.checkExisting && (await storageService.fileExists(path))) {
    const result = await storageService.uploadStream(stream, legacyOptions(options));
    logStored('name_taken', options, result.path);
    return result;
  }

  const result = await storageService.uploadStreamToPath(stream, {
    path,
    contentType: options.contentType,
    ifNotExists: true,
    ...(options.metadata && { metadata: options.metadata }),
  });
  logStored('row_id', options, result.path);
  return result;
}

/**
 * Stores an in-memory attachment under its row id. A taken name (e.g. a retried callback for an
 * existing row) keeps the existing object and stores this one under a legacy name.
 */
export async function uploadAttachmentBuffer(buffer: Buffer, options: NamedUploadOptions): Promise<UploadResult> {
  const path = namedPath(options);
  if (!path) {
    const result = await storageService.uploadFile(buffer, legacyOptions(options));
    logStored('no_row_id', options, result.path);
    return result;
  }

  try {
    const result = await storageService.uploadFileV2(buffer, {
      path,
      contentType: options.contentType,
      ifNotExists: true,
      ...(options.metadata && { metadata: options.metadata }),
    });
    logStored('row_id', options, result.path);
    return result;
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
    const result = await storageService.uploadFile(buffer, legacyOptions(options));
    logStored('name_taken', options, result.path);
    return result;
  }
}
