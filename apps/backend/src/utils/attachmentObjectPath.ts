import { sanitizeFilename } from '@xyne/storage';

/**
 * Attachment object names, after their message_attachments row:
 *   attachments/{scopeType}/{scopeId}/{yyyy}/{mm}/{rowId}{ext}         file
 *   attachments/{scopeType}/{scopeId}/{yyyy}/{mm}/{rowId}_thumb{ext}   thumbnail
 * Same folder as generateFilePath; same file-name rules as the gcs-copy-rename migration.
 */

/** Row ids allowed in an object name: no "/", "." or spaces. */
const SAFE_ROW_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Multi-part extensions kept whole. */
const MULTI_EXT = ['.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst', '.tar.lz4'];
/** Extensions kept; anything else means no extension. */
const SAFE_EXT = /^\.[A-Za-z0-9_-]{1,16}$/;
/** GCS object names are at most 1024 bytes. */
const MAX_NAME_BYTES = 1024;

export function isSafeRowId(rowId: unknown): rowId is string {
  return typeof rowId === 'string' && SAFE_ROW_ID.test(rowId);
}

/** Splits stem and extension; `.tar.gz` is one extension, odd ones count as none. */
export function splitExtension(base: string): { stem: string; ext: string } {
  const lower = base.toLowerCase();
  for (const multi of MULTI_EXT) {
    if (lower.endsWith(multi) && base.length > multi.length) {
      return { stem: base.slice(0, -multi.length), ext: base.slice(-multi.length) };
    }
  }
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return { stem: base, ext: '' }; // no dot, or a dotfile like ".env"
  const ext = base.slice(dot);
  return SAFE_EXT.test(ext) ? { stem: base.slice(0, dot), ext } : { stem: base, ext: '' };
}

export interface AttachmentObjectPathInput {
  rowId: string;
  /** Uploaded file name; for a thumbnail, its own name (e.g. "a.pdf_thumb.jpg"). */
  filename: string;
  scopeType?: string;
  scopeId?: string;
  thumb?: boolean;
  now?: Date;
}

/** Object name for an attachment row; throws on an unsafe id. */
export function attachmentObjectPath(input: AttachmentObjectPathInput): string {
  if (!isSafeRowId(input.rowId)) {
    throw new Error(`row id "${String(input.rowId)}" is not safe to use in an object name`);
  }
  const now = input.now ?? new Date();
  const parts = ['attachments'];
  if (input.scopeType && input.scopeId) parts.push(input.scopeType, input.scopeId);
  // Local time, as generateFilePath.
  parts.push(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'));

  // Extension of the sanitized name, as the migration read it.
  const { ext } = splitExtension(sanitizeFilename(input.filename));
  parts.push(`${input.rowId}${input.thumb ? '_thumb' : ''}${ext}`);

  const name = parts.join('/');
  if (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) {
    throw new Error(`object name is longer than ${MAX_NAME_BYTES} bytes`);
  }
  return name;
}
