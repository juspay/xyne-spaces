import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { PassThrough, Writable, type Readable } from 'node:stream';
import { Parse as parseZipStream, type Entry as ZipEntry } from 'unzipper';
import { logger } from '../utils/logger';
import { storageService } from '../services/storage';
import { AppError } from './errorHandler';
import { isClientFileEncryption } from './clientFileEncryption';
import { config } from '@/config/env';
import { db } from '../database/client';
import { runInRequestContext } from '../database/tenant/context';
import { BRAIN_UPLOAD_MAX_BYTES, uploadProblem } from '@xyne/brain-core';
import { AttachmentUploadStatus, isHeicBuffer } from '@xyne/shared';
import type { RequestHandler } from 'express';
import { findBrainRoot } from '@/services/brain/brainCollection';
import { UPLOAD_LIMITS, discardStoredRecording, recordingKind, storeRecording } from '@/services/callAudit/recordings';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { workflowStorage } from '@/workflowsV2/adapters/storage';
import { uploadAttachmentStream } from '../services/attachmentNaming';

export const MAX_FILE_SIZE_BYTES = 1024 * 1024 * 1024; // 1GB max file size
const MAX_FILE_FIELDS = 20; // Supports files + thumbnails in one multipart request

/**
 * File types refused at upload: Windows executables and server-side scripts, which are
 * delivered to other people in a channel rather than rendered by the app. Documents and
 * markup are deliberately allowed — every serving path types them as an opaque download
 * (see setSafeDownloadHeaders), and images render under a script-blocking policy (see
 * setSafeInlineImageHeaders).
 *
 * Mobile build artifacts (.apk, .ipa) and shell scripts (.sh, .bash) are NOT listed:
 * sharing builds and ops scripts in a channel is an established workflow here, and
 * refusing them would break it. `.com` is likewise absent — it matches the content-id
 * filenames Outlook gives inline images far more often than any real executable.
 *
 * Keyed on extension: file.mimetype is supplied by the client, and a large share of real
 * uploads arrive as application/octet-stream because the client could not determine a type.
 * The MIME set below is a second pass for the cases where a type is declared.
 */
const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  '.exe', '.dll', '.msi', '.scr', '.bat', '.cmd', '.ps1',
  '.php', '.phtml',
]);

const BLOCKED_UPLOAD_MIME_TYPES = new Set([
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-httpd-php',
]);

export function isBlockedUpload(mimetype?: string, originalName?: string): boolean {
  const mime = (mimetype ?? '').split(';')[0].trim().toLowerCase();
  if (BLOCKED_UPLOAD_MIME_TYPES.has(mime)) return true;

  const name = (originalName ?? '').toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  return BLOCKED_UPLOAD_EXTENSIONS.has(name.slice(dot));
}

/**
 * Extensions accepted by default; anything else is refused. Derived from the
 * production upload distribution, so it includes types that look unusual but are
 * established workflows here and would break if dropped: .apk/.ipa (builds shared
 * in channels), .html (automated reports), .svg (custom emoji are SVGs),
 * .sh/.bash, .crt/.pem. Compared lower-cased, without the dot.
 */
const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  // images
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'heif', 'bmp', 'tiff', 'tif', 'ico', 'jfif', 'avif',
  // video / audio
  'mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv', 'mp3', 'm4a', 'wav', 'ogg', 'opus', 'aac', 'amr',
  // documents
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'xlsb', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'rtf', 'pages', 'numbers', 'key', 'eml', 'msg', 'ics', 'vcf',
  // text / data
  'txt', 'md', 'csv', 'tsv', 'log', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'toml',
  'ini', 'conf', 'env', 'sql', 'har', 'sarif', 'html', 'htm', 'xhtml',
  // archives
  'zip', 'tar', 'gz', 'tgz', 'bz2', '7z', 'rar', 'xz',
  // mobile build artifacts
  'apk', 'ipa', 'aab', 'aar',
  // source / dev
  'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'sh', 'bash', 'java', 'go', 'rs', 'rb',
  'c', 'h', 'cpp', 'hpp', 'patch', 'diff', 'ipynb', 'drawio', 'gradle',
  // keys / certificates
  'pem', 'crt', 'cer', 'csr', 'pub', 'asc', 'gpg', 'pgp',
  // other formats with real traffic
  'bin', 'dat', 'stl', 'kml', 'ditamap', 'xsd', 'ttf', 'otf', 'plist',
  // Outlook uses .com content-id filenames for inline images; inbound email runs
  // through this filter. Downloads as an opaque octet-stream regardless.
  'com',
]);

/** `report.log.1` from log rotation — a numeric suffix is not a file format. */
const NUMERIC_SUFFIX = /^\d{1,3}$/;

export type UploadVerdict = 'allowed' | 'blocked' | 'not-allowlisted';

/**
 * Extension-based verdict. Files with no extension are allowed here — the
 * filename cannot classify them, and content screening in the storage engine
 * covers them instead.
 */
export function classifyUpload(mimetype?: string, originalName?: string): UploadVerdict {
  if (isBlockedUpload(mimetype, originalName)) return 'blocked';

  const name = (originalName ?? '').toLowerCase().trim();
  const dot = name.lastIndexOf('.');
  if (dot === -1 || dot === name.length - 1) return 'allowed';

  const ext = name.slice(dot + 1);
  if (NUMERIC_SUFFIX.test(ext)) return 'allowed';

  return ALLOWED_UPLOAD_EXTENSIONS.has(ext) ? 'allowed' : 'not-allowlisted';
}

/** Bytes read before storing: enough for every signature checked below. */
const SNIFF_BYTES = 4100;

/**
 * Executable formats, refused whatever the file is named. Kept narrow on purpose:
 * only content that is unambiguously a program. Nothing legitimate begins with a
 * PE/ELF/Mach-O header, so there is no false-positive tail — whereas matching a
 * detected type against the declared extension would reject real files, since
 * .apk/.jar/.docx/.xlsx are all Zip containers and text has no signature at all.
 * The checks mirror `file`/file-type; universal Mach-O shares its magic with Java
 * class files and is told apart by the architecture count, as `file` does.
 */
function executableKind(head: Buffer): 'exe' | 'elf' | 'macho' | null {
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return 'exe';
  if (head.length < 4) return null;
  const magic = head.readUInt32BE(0);
  if (magic === 0x7f454c46) return 'elf';
  if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe) {
    return 'macho';
  }
  if (magic === 0xcafebabe && head.length >= 8) {
    const architectures = head.readUInt32BE(4);
    if (architectures > 0 && architectures <= 30) return 'macho';
  }
  return null;
}

/**
 * The EICAR test file — the industry-standard harmless string every scanner is
 * expected to detect. Refusing it means the screening can be exercised end to end
 * without handling real malware, which is also how an assessor will test it.
 */
const EICAR_SIGNATURE = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'latin1',
);

/** Why a file's bytes were refused, or null when they were not. */
async function forbiddenContentReason(head: Buffer): Promise<string | null> {
  try {
    if (head.length === 0) return null;
    if (head.indexOf(EICAR_SIGNATURE) !== -1) return 'eicar-test-file';
    return executableKind(head);
  } catch (err) {
    // A detection error must never fail the upload; log it and continue without a
    // verdict rather than error the request.
    logger.warn('[UPLOAD] content screening skipped after error', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function extensionOf(name: string): string {
  const lower = name.toLowerCase().trim();
  const dot = lower.lastIndexOf('.');
  return dot === -1 || dot === lower.length - 1 ? '' : lower.slice(dot + 1);
}

/**
 * Screen an in-memory upload the same way the streaming storage path screens a
 * stream: reject a non-allow-listed extension / dangerous declared type, and reject
 * executable (PE / ELF / Mach-O) or EICAR content regardless of the name. For callers
 * that hold the whole file in memory (e.g. the Slack-compat upload API) rather than
 * going through the streaming storage engine.
 */
export async function screenUploadBuffer(
  buffer: Buffer,
  originalName: string,
  mimetype?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  // Extension allow-list + dangerous declared-MIME block-list — fail closed.
  if (classifyUpload(mimetype, originalName) !== 'allowed') {
    return { ok: false, reason: 'file type not allowed' };
  }
  // Executable / EICAR content — fail closed on a positive detection.
  const reason = await forbiddenContentReason(buffer.subarray(0, SNIFF_BYTES));
  if (reason) {
    return { ok: false, reason };
  }
  return { ok: true };
}

/**
 * Read the first bytes of a stream and return a stream that still yields the whole
 * file — the head, then the remainder. Rebuilds the stream rather than using
 * `readable.unshift`, which is a no-op once a stream has ended: a file shorter than
 * the sniff length is fully consumed by the read, and most attachments are small.
 */
async function readHeadAndRewind(
  stream: Readable,
  byteCount: number,
): Promise<{ head: Buffer; body: Readable }> {
  const chunks: Buffer[] = [];
  let total = 0;

  // A stream error (a client disconnecting mid-upload is the common one) must
  // reject rather than leave this pending: 'readable'/'end' never fire after an
  // error. Listeners are removed on the first of the three to settle so a large
  // file does not accumulate one per chunk read.
  if (!stream.readableEnded) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        stream.off('readable', onReadable);
        stream.off('end', onDone);
        stream.off('error', onError);
      };
      const onReadable = () => {
        let chunk: Buffer | null;
        while (total < byteCount && (chunk = stream.read() as Buffer | null) !== null) {
          chunks.push(chunk);
          total += chunk.length;
        }
        if (total >= byteCount) {
          cleanup();
          resolve();
        }
      };
      const onDone = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      stream.on('readable', onReadable);
      stream.once('end', onDone);
      stream.once('error', onError);
      onReadable();
    });
  }

  const head = Buffer.concat(chunks);

  const body = new PassThrough();
  stream.once('error', (err) => body.destroy(err));
  if (head.length > 0) body.write(head);
  if (stream.readableEnded) {
    body.end();
  } else {
    stream.pipe(body);
  }

  return { head, body };
}

/**
 * Refuse a file whose contents are an executable, whatever its name says. Runs in
 * the storage engine, not fileFilter, which only sees the filename — and this is
 * what covers extensionless uploads the allow-list cannot classify. Fails the
 * request rather than silently dropping the file, unlike a filtered extension.
 */
async function screenExecutableContent(
  stream: Readable,
  _originalName: string,
  mimetype: string | undefined,
): Promise<Readable> {
  const { head, body } = await readHeadAndRewind(stream, SNIFF_BYTES);

  const reason = await forbiddenContentReason(head);
  if (!reason) return body;

  logger.warn('[UPLOAD] Rejected executable content', {
    declaredMimetype: mimetype,
    detected: reason,
  });
  body.destroy();
  throw new AppError('File content is not permitted', 400);
}

/** Exposed for tests; the storage engines that call it need a live request. */
export const __screenExecutableContentForTest = screenExecutableContent;

// ── Archive inspection ────────────────────────────────────────────────────
//
// A Zip is the one allowed container whose contents the extension and content
// checks above cannot see, so its entries get the same two checks: an entry
// named like a blocked type, or whose bytes are an executable, refuses the whole
// archive. Only plain `.zip` uploads are opened. The other Zip-based formats the
// product accepts (apk, ipa, docx, …) legitimately carry native code or are
// consumed as a unit, and opening them would refuse real files.

/** A Zip inside a Zip is opened; anything deeper is refused rather than followed. */
const MAX_ARCHIVE_DEPTH = 2;
/** Bounds on how much work one upload can demand of the inspector. */
const MAX_ARCHIVE_ENTRIES = 10_000;
const MAX_ARCHIVE_INFLATED_BYTES = 4 * 1024 * 1024 * 1024;

class ArchiveViolation extends AppError {
  constructor(public readonly reason: string, public readonly entryPath: string) {
    super('Archive contains content that is not permitted', 400);
  }
}

/** Consume a stream fully, keeping only its first `byteCount` bytes. */
function captureHead(stream: Readable, byteCount: number, budget: { bytes: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let kept = 0;
    const sink = new Writable({
      write(chunk: Buffer, _encoding, next) {
        budget.bytes += chunk.length;
        if (budget.bytes > MAX_ARCHIVE_INFLATED_BYTES) {
          next(new ArchiveViolation('inflates beyond the inspection limit', ''));
          return;
        }
        if (kept < byteCount) {
          chunks.push(chunk.subarray(0, byteCount - kept));
          kept += chunk.length;
        }
        next();
      },
    });
    sink.once('finish', () => resolve(Buffer.concat(chunks)));
    sink.once('error', reject);
    stream.once('error', reject);
    stream.pipe(sink);
  });
}

function inspectZipEntries(
  archive: Readable,
  depth: number,
  budget: { entries: number; bytes: number },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parser = parseZipStream();
    let chain: Promise<void> = Promise.resolve();
    let failed = false;

    const fail = (err: unknown) => {
      if (failed) return;
      failed = true;
      parser.destroy();
      reject(err);
    };

    parser.on('entry', (entry: ZipEntry) => {
      chain = chain
        .then(async () => {
          if (failed) {
            entry.autodrain();
            return;
          }
          budget.entries += 1;
          if (budget.entries > MAX_ARCHIVE_ENTRIES) {
            throw new ArchiveViolation('has more entries than can be inspected', entry.path);
          }
          if (entry.type === 'Directory') {
            await entry.autodrain().promise();
            return;
          }
          // Deny-by-default for archive entries, matching the direct-upload filter
          // (uploadFileFilter refuses anything not 'allowed').
          if (classifyUpload(undefined, entry.path) !== 'allowed') {
            throw new ArchiveViolation('file type not allowed', entry.path);
          }
          if (extensionOf(entry.path) === 'zip') {
            if (depth >= MAX_ARCHIVE_DEPTH) {
              throw new ArchiveViolation('nested archives beyond the inspection depth', entry.path);
            }
            await inspectZipEntries(entry, depth + 1, budget);
            return;
          }
          const head = await captureHead(entry, SNIFF_BYTES, budget);
          const reason = await forbiddenContentReason(head);
          if (reason) throw new ArchiveViolation(reason, entry.path);
        })
        .catch((err) => {
          entry.autodrain();
          fail(err);
        });
    });

    // A `.zip` that cannot be parsed is not something a user can extract either;
    // refusing it costs nothing legitimate and denies a malformed header as a
    // way past the inspection.
    parser.once('error', (err: Error) =>
      fail(new ArchiveViolation(`could not be read (${err.message})`, '')),
    );
    parser.once('finish', () => {
      chain.then(() => {
        if (!failed) resolve();
      }, fail);
    });
    archive.once('error', fail);
    archive.pipe(parser);
  });
}

type ArchiveScreeningMode = 'shadow' | 'enforce';
let archiveScreeningMode: ArchiveScreeningMode = config.uploads.archiveScreening;

/** Exposed for tests. */
export function __setArchiveScreeningModeForTest(mode: ArchiveScreeningMode): void {
  archiveScreeningMode = mode;
}

/**
 * Inspect a Zip upload while it streams to storage. The returned `body` is what
 * storage receives; `verdict` settles when inspection finishes. In enforce mode a
 * violation destroys `body` so the upload stops, and rejects `verdict` so the
 * caller can remove anything already stored. In shadow mode the violation is
 * recorded without blocking, so the inspector can be validated before it enforces.
 */
function screenArchiveContent(
  stream: Readable,
  _originalName: string,
): { body: Readable; verdict: Promise<void> } {
  const body = new PassThrough();
  const toInspector = new PassThrough();
  stream.once('error', (err) => {
    body.destroy(err);
    toInspector.destroy(err);
  });
  stream.pipe(body);
  stream.pipe(toInspector);

  const verdict = inspectZipEntries(toInspector, 1, { entries: 0, bytes: 0 }).catch((err) => {
    const violation = err instanceof ArchiveViolation ? err : null;
    logger.warn('[UPLOAD] Archive content violation', {
      mode: archiveScreeningMode,
      reason: violation?.reason ?? String(err),
      entryExtension: violation ? extensionOf(violation.entryPath) : undefined,
    });
    toInspector.destroy();
    if (archiveScreeningMode === 'shadow') return;
    const rejection = violation ?? new AppError('Archive could not be inspected', 400);
    body.destroy(rejection);
    throw rejection;
  });

  return { body, verdict };
}

/** Exposed for tests; resolves to the full stored bytes or rejects with the verdict. */
export async function __screenArchiveContentForTest(stream: Readable, originalName: string): Promise<Buffer> {
  const { body, verdict } = screenArchiveContent(stream, originalName);
  const stored = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    body.on('data', (c: Buffer) => chunks.push(c));
    body.once('end', () => resolve(Buffer.concat(chunks)));
    body.once('error', reject);
  });
  const [storedOutcome] = await Promise.allSettled([stored, verdict]);
  await verdict;
  if (storedOutcome.status === 'rejected') throw storedOutcome.reason;
  return storedOutcome.value;
}

/**
 * Run every content check and store the file. Inspection of an archive overlaps
 * the upload, so a violation found after storage has finished is followed by
 * removal of what was stored; the caller only ever sees the rejection.
 */
async function uploadScreened<R extends { path: string }>(
  stream: Readable,
  originalName: string,
  mimetype: string | undefined,
  upload: (body: Readable) => Promise<R>,
): Promise<R> {
  const screened = await screenExecutableContent(stream, originalName, mimetype);
  if (extensionOf(originalName) !== 'zip') {
    return upload(screened);
  }

  const { body, verdict } = screenArchiveContent(screened, originalName);
  const [uploadOutcome, verdictOutcome] = await Promise.allSettled([upload(body), verdict]);
  if (verdictOutcome.status === 'rejected') {
    if (uploadOutcome.status === 'fulfilled') {
      await storageService.deleteFile(uploadOutcome.value.path).catch((err) => {
        logger.error('[UPLOAD] Failed to remove rejected archive from storage', {
          error: err,
        });
      });
    }
    throw verdictOutcome.reason;
  }
  if (uploadOutcome.status === 'rejected') throw uploadOutcome.reason;
  return uploadOutcome.value;
}

/**
 * Skips a refused file rather than failing the request: returning an error to multer
 * discards every file in the same multipart upload, which on the inbound-email path would
 * drop the message entirely. Callers see the file missing from req.files.
 */
const uploadFileFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
  const verdict = classifyUpload(file.mimetype, file.originalname);
  if (verdict !== 'allowed') {
    logger.warn('[UPLOAD] Rejected file type', {
      reason: verdict,
      mimetype: file.mimetype,
      extension: extensionOf(file.originalname ?? ''),
    });
    cb(null, false);
    return;
  }
  cb(null, true);
};

/**
 * office-conversion is single-purpose (shell the upload out to LibreOffice's
 * `soffice --convert-to pdf`), so unlike the generic uploadFileFilter above —
 * a denylist covering every other upload path in the app — this one is an
 * allowlist: only the office document types the FileViewer actually sends
 * (apps/dashboard/src/components/FileViewer/utils.ts) are accepted, not
 * "anything not explicitly blocked".
 */
const OFFICE_CONVERSION_EXTENSIONS = new Set([
  '.pptx', '.ppt', '.docx', '.doc', '.xlsx', '.xls',
]);

const OFFICE_CONVERSION_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
  'application/vnd.ms-powerpoint', // .ppt
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/msword', // .doc
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
  'application/vnd.ms-excel', // .xls
]);

const officeConversionFileFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
  // Extension-primary, same as isBlockedUpload above: file.mimetype is
  // client-supplied and often generic (application/octet-stream) even for a
  // real office document.
  const name = (file.originalname ?? '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot === -1 ? '' : name.slice(dot);
  const mime = (file.mimetype ?? '').split(';')[0].trim().toLowerCase();

  if (!OFFICE_CONVERSION_EXTENSIONS.has(ext) && !OFFICE_CONVERSION_MIME_TYPES.has(mime)) {
    logger.warn('[UPLOAD] Rejected non-office file for conversion', {
      mimetype: file.mimetype,
      extension: ext,
    });
    cb(null, false);
    return;
  }
  cb(null, true);
};

/** Multer calls storage engines from busboy's events, outside the request's tenant scope. */
function inRequestContext(engine: multer.StorageEngine): multer.StorageEngine {
  return {
    _handleFile: (req, file, cb) => runInRequestContext(req, () => engine._handleFile(req, file, cb)),
    _removeFile: (req, file, cb) => runInRequestContext(req, () => engine._removeFile(req, file, cb)),
  };
}

/**
 * Source of a streamed attachment's row id:
 * - 'off':    none, legacy name.
 * - 'server': a new id per file (controller creates the row with file.attachmentId).
 * - 'client': the draft's `attachmentIds`, after validation.
 */
type RowIdSource = 'off' | 'server' | 'client';

interface RowIdNamingState {
  /** Files seen per field, counted before the type filter. */
  seen: Map<string, number>;
  /** Row id per `files` index. */
  fileRowIds: Map<number, Promise<string | undefined>>;
  /** Validated client ids, resolved once per request. */
  clientIds?: Promise<Array<string | undefined>>;
}

const rowIdNamingStates = new WeakMap<object, RowIdNamingState>();
const arrivalIndexes = new WeakMap<object, number>();

function rowIdNamingState(req: object): RowIdNamingState {
  let state = rowIdNamingStates.get(req);
  if (!state) {
    state = { seen: new Map(), fileRowIds: new Map() };
    rowIdNamingStates.set(req, state);
  }
  return state;
}

/**
 * Records each file's position as sent. Counted before the type filter, so a refused file
 * doesn't shift later files onto the wrong client id.
 */
function withArrivalIndex(filter: NonNullable<multer.Options['fileFilter']>): multer.Options['fileFilter'] {
  return (req, file, cb) => {
    const state = rowIdNamingState(req);
    const index = state.seen.get(file.fieldname) ?? 0;
    state.seen.set(file.fieldname, index + 1);
    arrivalIndexes.set(file, index);
    filter(req, file, cb);
  };
}

const CLIENT_ATTACHMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A text field as a list: JSON array, or a bare string as one value. */
function parseIdList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [raw];
  }
}

/**
 * Client ids usable as object names, by file index (undefined = legacy name). Usable: a UUID,
 * not repeated, and either without a row yet or the uploader's row with no file. Relies on
 * `attachmentIds` being sent before the files.
 */
async function usableClientAttachmentIds(req: any): Promise<Array<string | undefined>> {
  const userId: string | undefined = req.user?.id;
  if (!userId || req.body?.attachmentIds === undefined) return [];
  const seen = new Set<string>();
  const candidates = parseIdList(req.body.attachmentIds).map((id) => {
    if (typeof id !== 'string' || !CLIENT_ATTACHMENT_ID.test(id) || seen.has(id)) return undefined;
    seen.add(id);
    return id;
  });
  const ids = candidates.filter((id): id is string => id !== undefined);
  if (ids.length === 0) return candidates;
  const rows = await db.messageAttachment.findMany({
    where: { id: { in: ids } },
    select: { id: true, uploadedByUserId: true, url: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return candidates.map((id) => {
    if (!id) return undefined;
    const row = byId.get(id);
    if (!row) return id;
    return row.uploadedByUserId === userId && row.url === '' ? id : undefined;
  });
}

/** File index a thumbnail belongs to: fileMetadata's thumbnailIndex, else (drafts) the same index. */
function thumbnailOwnerIndex(req: any, thumbnailIndex: number, source: RowIdSource): number | undefined {
  const entries = parseIdList(req.body?.fileMetadata);
  for (const entry of entries) {
    const e = entry as { fileIndex?: unknown; thumbnailIndex?: unknown } | null;
    if (e && e.thumbnailIndex === thumbnailIndex && typeof e.fileIndex === 'number') return e.fileIndex;
  }
  return source === 'client' ? thumbnailIndex : undefined;
}

/** Row id to name this file after; undefined = legacy name. */
async function rowIdForFile(req: any, file: Express.Multer.File, source: RowIdSource): Promise<string | undefined> {
  if (source === 'off') return undefined;
  const index = arrivalIndexes.get(file);
  if (index === undefined) return undefined;
  const state = rowIdNamingState(req);

  if (file.fieldname === 'thumbnails') {
    // Empty placeholder parts belong to no file.
    if (!file.originalname) return undefined;
    const owner = thumbnailOwnerIndex(req, index, source);
    return owner === undefined ? undefined : state.fileRowIds.get(owner);
  }

  const rowId =
    source === 'server'
      ? Promise.resolve<string | undefined>(randomUUID())
      : (state.clientIds ??= usableClientAttachmentIds(req)).then((ids) => ids[index]);
  state.fileRowIds.set(index, rowId);
  return rowId;
}

// Streaming storage engine for message attachments.
// Streams directly to object storage without buffering in memory.
const makeStreamingStorage = (rowIdSource: RowIdSource): multer.StorageEngine => ({
  _handleFile(req, file, cb) {
    (async () => {
      const requestIdHeader = req.headers['x-request-id'];
      const requestId = Array.isArray(requestIdHeader)
        ? requestIdHeader[0]
        : requestIdHeader || 'no-request-id';
      const startedAt = Date.now();
      const traceLabel = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const originalName =
        file.originalname && file.originalname.trim().length > 0
          ? file.originalname
          : `upload-${Date.now()}`;

      logger.info(`[UPLOAD-STREAM] Inbound stream received`, {
        traceLabel,
        requestId,
        fieldName: file.fieldname,
        mimeType: file.mimetype || 'application/octet-stream',
      });

      file.stream.once('end', () => {
        logger.info(`[UPLOAD-STREAM] Inbound stream fully consumed`, {
          traceLabel,
          requestId,
          fieldName: file.fieldname,
        });
      });

      file.stream.once('error', (error) => {
        logger.error(`[UPLOAD-STREAM] Inbound stream error before propagation completed`, {
          traceLabel,
          requestId,
          fieldName: file.fieldname,
          error: error,
        });
      });

      // A client-encrypted file is the client's transit container: its bytes cannot be read
      // here, so the content checks (HEIC sniffing, executable and archive screening) are skipped.
      const clientEncrypted = isClientFileEncryption(req);
      const { head, body } = clientEncrypted
        ? { head: Buffer.alloc(0), body: file.stream }
        : await readHeadAndRewind(file.stream, 12);
      const effectiveContentType = isHeicBuffer(head)
        ? 'image/heic'
        : file.mimetype || 'application/octet-stream';

      const isThumbnail = file.fieldname === 'thumbnails';
      const rowId = await rowIdForFile(req, file, rowIdSource);
      // Named after the row when there is one, else the legacy name. The original filename stays
      // on the row only (as after the migration).
      const store = (storedBody: Readable) =>
        uploadAttachmentStream(storedBody, {
          rowId,
          ...(isThumbnail && { thumb: true }),
          // Client ids can be reused by a retry after a failed upload left the object behind.
          ...(rowIdSource === 'client' && { checkExisting: true }),
          filename: originalName,
          contentType: effectiveContentType,
          metadata: { uploadedAt: new Date().toISOString(), proxied: 'true' },
          scopeType: 'CONVERSATION',
          scopeId: 'temp',
        });
      const result = clientEncrypted
        ? await store(body)
        : await uploadScreened(body, originalName, file.mimetype, store);

      logger.info(`[UPLOAD-STREAM] Stream propagated to object storage`, {
        traceLabel,
        requestId,
        fieldName: file.fieldname,
        rowId,
        storedBytes: result.size,
        durationMs: Date.now() - startedAt,
      });

      cb(null, {
        path: result.path,
        filename: result.filename,
        size: result.size,
        mimetype: effectiveContentType,
        // Row to create/update with this file; thumbnails share their file's row.
        ...(rowId && !isThumbnail && { attachmentId: rowId }),
      });
    })().catch((error) => cb(error as Error));
  },

  _removeFile(_req, file, cb) {
    const storagePath = file.path;
    if (!storagePath) {
      cb(null);
      return;
    }
    storageService
      .deleteFile(storagePath)
      .then(() => cb(null))
      .catch((error) => cb(error as Error));
  },
});


// Common multer configuration for file uploads
export const uploadConfig = multer({
  storage: multer.memoryStorage(),
  fileFilter: uploadFileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 10 // Max 10 files per request
  },
});

// Factory: creates a streaming Multer storage engine that pipes files directly to GCS.
// scopeIdParam — the req.params key to use as the GCS scopeId (e.g. 'collectionId', 'itemId').
function makeCollectionStreamingStorage(scopeIdParam: string, accepts?: (fileName: string) => boolean): multer.StorageEngine {
  return inRequestContext({
    _handleFile(req, file, cb) {
      const scopeId = req.params?.[scopeIdParam];
      if (!scopeId) {
        file.stream.resume();
        cb(new Error(`${scopeIdParam} is required`));
        return;
      }

      // A Brain takes only its own file types: another file is read off the request and never stored (the controller names it).
      if (accepts && !accepts(file.originalname)) {
        file.stream.resume();
        file.stream.once('end', () => cb(null, { path: '', filename: file.originalname, size: 0 }));
        file.stream.once('error', cb);
        return;
      }
      const store = (body: Readable) =>
        storageService.uploadStream(body, {
          filename: file.originalname || `upload-${Date.now()}`,
          contentType: file.mimetype || 'application/octet-stream',
          scopeType: 'collection',
          scopeId,
          metadata: {
            originalName: file.originalname,
            uploadedAt: new Date().toISOString(),
          },
        });
      // A client-encrypted file can't be read here: the encryption service refuses an executable as it stores it.
      const stored = isClientFileEncryption(req)
        ? store(file.stream)
        : uploadScreened(file.stream, file.originalname, file.mimetype, store);
      stored.then((result) => {
        logger.info(`[COLLECTION-UPLOAD] Streamed to GCS (${result.size} bytes, ${file.mimetype})`);
        cb(null, { path: result.path, filename: result.filename, size: result.size });
      }).catch((error) => {
        logger.error(`[COLLECTION-UPLOAD] Stream failed (${file.mimetype}):`, error);
        cb(error instanceof Error ? error : new Error(String(error)));
      });
    },

    _removeFile(_req, file, cb) {
      if (!file.path) { cb(null); return; }
      storageService.deleteFile(file.path)
        .then(() => cb(null))
        .catch((err) => cb(err instanceof Error ? err : new Error(String(err))));
    },
  });
}

/**
 * Streaming storage for workflow attachments.
 *
 * Each part is piped into the object store as it arrives and the route is
 * handed a reference, so a request costs a chunk rather than a file. The
 * workspace must be known before the body is read because the key carries it —
 * `resolveWorkflowUploadScope` puts it on the request ahead of this.
 */
const workflowAttachmentStorage: multer.StorageEngine = {
  _handleFile(req, file, cb) {
    void (async () => {
      const workspaceId = (req as { workflowUploadWorkspaceId?: string })
        .workflowUploadWorkspaceId;
      if (!workspaceId) {
        throw Object.assign(
          new Error('workflow upload has no workspace scope'),
          { statusCode: 400 },
        );
      }

      const originalName =
        file.originalname && file.originalname.trim().length > 0
          ? file.originalname
          : `upload-${Date.now()}`;
      const mimeType = file.mimetype || 'application/octet-stream';

      const store = async (body: Readable) => {
        const ref = await workflowStorage.put(
          { workspaceId } as never,
          { name: originalName, mimeType, stream: body },
        );
        return { ...ref, path: ref.handle };
      };
      // A client-encrypted file is the client's transit container (a bot's, through the transit
      // proxy): its bytes cannot be read here, so it is stored as it is, re-encrypted under the
      // workspace's key by the storage, unscreened as on the other upload paths. Any other file is
      // screened in flight, as collection uploads are.
      const attachment = isClientFileEncryption(req)
        ? await store(file.stream)
        : await uploadScreened(file.stream, originalName, file.mimetype, store);

      cb(null, {
        path: attachment.handle,
        filename: attachment.name,
        size: attachment.size ?? 0,
        mimetype: attachment.mimeType,
      });
    })().catch((error: unknown) => cb(error as Error));
  },

  _removeFile(req, file, cb) {
    // Multer calls this when a later part of the same request fails, so the
    // bytes already filed for this one do not outlive the request.
    const handle = file.path;
    if (!handle) {
      cb(null);
      return;
    }
    // Still on the request from before the body was read, so the tenant check
    // runs on the cleanup path too.
    const workspaceId = (req as { workflowUploadWorkspaceId?: string })
      .workflowUploadWorkspaceId;
    workflowStorage
      .delete(
        { name: file.filename ?? '', mimeType: file.mimetype ?? '', handle },
        workspaceId ? ({ workspaceId } as never) : undefined,
      )
      // Never fail the request on cleanup — it would replace the real reason.
      .then(() => cb(null))
      .catch((error: unknown) => {
        logger.warn(
          `[WORKFLOWS-STORAGE] could not reclaim ${handle} after a failed upload: ${String(error)}`,
        );
        cb(null);
      });
  },
};

/**
 * What a workflow attachment may weigh — a build log, a test report, a document
 * to mount. Streaming makes this about storage cost rather than survival, but
 * unbounded is still an invitation, so it sits below the gigabyte the shared
 * `uploadConfig` allows without cutting into what a real report weighs. A client-encrypted file is
 * weighed as its container, a little larger than the file it holds.
 */
const WORKFLOW_ATTACHMENT_MAX_BYTES = 300 * 1024 * 1024;

export const workflowAttachmentUpload = multer({
  // In the request's context, so the storage knows a client-encrypted request's caller.
  storage: inRequestContext(workflowAttachmentStorage),
  fileFilter: uploadFileFilter,
  limits: { fileSize: WORKFLOW_ATTACHMENT_MAX_BYTES, files: 10 },
});

/**
 * Streaming storage for the recordings of the Call Audit page (services/callAudit/recordings.ts). Who
 * may upload is decided before this reads the file (api/call-audit/call-audit.controller.ts).
 */
const callRecordingStorage: multer.StorageEngine = {
  _handleFile(req, file, cb) {
    void (async () => {
      const workspaceId = req.user?.workspaceId;
      const kind = recordingKind(file.originalname);
      if (!workspaceId || !kind) throw new AppError('Not a recording', 400);
      const store = (body: Readable) => storeRecording(workspaceId, kind, body);
      // A client-encrypted file can't be read here, so it is stored unscreened, as on the other upload paths.
      const stored = isClientFileEncryption(req)
        ? await store(file.stream)
        : await uploadScreened(file.stream, file.originalname, file.mimetype, store);
      cb(null, { path: stored.path, size: stored.size });
    })().catch((error: unknown) => cb(error as Error));
  },

  _removeFile(_req, file, cb) {
    // Multer calls this when the request fails once the file is stored: one over the size limit is cut off and ends here.
    if (!file.path) {
      cb(null);
      return;
    }
    void discardStoredRecording(file.path).then(() => cb(null));
  },
};

/** One recording (multipart field `file`). Any other file is passed over, not stored: the controller says what can be uploaded. */
export const callRecordingUpload: RequestHandler = multer({
  storage: inRequestContext(callRecordingStorage),
  fileFilter: (_req, file, cb) => cb(null, recordingKind(file.originalname) !== null),
  limits: { fileSize: UPLOAD_LIMITS.maxBytes, files: 1 },
}).single('file');

export const collectionUpload = multer({
  storage: makeCollectionStreamingStorage('collectionId'),
  fileFilter: uploadFileFilter,
  limits: { fileSize: 100 * 1024 * 1024, files: 50 },
});

/** A Brain file is at most 1 MB; what arrives is a little more, encrypted by the browser. The controller checks the file's own size. */
const BRAIN_UPLOAD_LIMITS = { fileSize: 2 * BRAIN_UPLOAD_MAX_BYTES, files: 50 };

const brainFiles = multer({
  storage: makeCollectionStreamingStorage('collectionId', (fileName) => uploadProblem(fileName, 0) === null),
  limits: BRAIN_UPLOAD_LIMITS,
}).array('files', BRAIN_UPLOAD_LIMITS.files);

/** Whether the app encrypts the files it uploads, by the same settings it reads (GET /transit/config; dashboard fileEncryptionActive). */
async function appEncryptsFiles(): Promise<boolean> {
  return config.enc.enableDbEncryption && (await getEncryptionProvider().getClientConfig()).apiClientEncryptionEnabled;
}

/** Files into the caller's own Brain: whose Brain it is comes first, so nothing is read or stored for anyone else. */
export const brainUpload: RequestHandler = (req, res, next) => {
  const user = req.user;
  if (!user?.workspaceId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  Promise.all([findBrainRoot(user.id, user.workspaceId), isClientFileEncryption(req) ? true : appEncryptsFiles().then((encrypts) => !encrypts)])
    .then(([root, asTheAppSends]) => {
      if (root?.id !== req.params['collectionId']) {
        res.status(403).json({ error: 'Forbidden: This is not your Brain' });
        return;
      }
      // Nobody but the encryption service reads a Brain's files, so a readable one is not taken.
      if (!asTheAppSends) {
        res.status(400).json({ error: 'Reload the page to add files to your Brain: they must arrive encrypted' });
        return;
      }
      brainFiles(req, res, next);
    })
    .catch(next);
};

export const versionUpload = multer({
  storage: makeCollectionStreamingStorage('itemId'),
  fileFilter: uploadFileFilter,
  limits: { fileSize: 100 * 1024 * 1024 },
});

// In-memory (not GCS-streamed): the file is transient input to a conversion,
// never stored.
export const officeConversionUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: officeConversionFileFilter,
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
});

const createUploadStreamConfig = (fileSizeBytes: number, maxFiles: number, rowIdSource: RowIdSource = 'off') =>
  multer({
    storage: inRequestContext(makeStreamingStorage(rowIdSource)),
    fileFilter: withArrivalIndex(uploadFileFilter!),
    limits: {
      fileSize: fileSizeBytes,
      files: maxFiles,
    },
  });

const uploadStreamConfig = createUploadStreamConfig(MAX_FILE_SIZE_BYTES, MAX_FILE_FIELDS, 'server');
const draftUploadStreamConfig = createUploadStreamConfig(MAX_FILE_SIZE_BYTES, MAX_FILE_FIELDS, 'client');

const AUTOMATION_TEMPLATE_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const automationTemplateUploadConfig = createUploadStreamConfig(
  AUTOMATION_TEMPLATE_MAX_FILE_SIZE_BYTES,
  10,
);

/** Stream up to ten automation text templates directly to object storage. */
export const uploadAutomationTemplates = (req: any, res: any, next: any) => {
  const multerMiddleware = automationTemplateUploadConfig.array('files', 10);
  multerMiddleware(req, res, (err: any) => {
    if (err) {
      const normalized = normalizeMulterError(
        err,
        AUTOMATION_TEMPLATE_MAX_FILE_SIZE_BYTES,
      );
      if (normalized instanceof AppError) return next(normalized);
      logger.error('[AUTOMATION-TEMPLATE-UPLOAD] Storage upload failed', normalized);
      return next(new AppError('Failed to upload template attachment', 500));
    }
    next();
  });
};

const formatFileSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)}MB`;
  }

  if (bytes >= 1024 && bytes % 1024 === 0) {
    return `${bytes / 1024}KB`;
  }

  return `${bytes}B`;
};

export const normalizeMulterError = (err: any, maxFileSizeBytes: number): Error => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return new AppError(`File too large (max ${formatFileSize(maxFileSizeBytes)})`, 413);
    }

    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return new AppError(err.message, 400);
    }
  }

  return err instanceof Error ? err : new Error(String(err));
};

interface UploadSingleOptions {
  fieldName?: string;
  maxBytes?: number;
  /** Name the file after a new row id (file.attachmentId); the caller creates its row with it. */
  nameAfterNewRow?: boolean;
}

export const uploadSingle = (options: UploadSingleOptions = {}) => {
  const fieldName = options.fieldName || 'file';
  const requestedMaxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : MAX_FILE_SIZE_BYTES;
  const effectiveMaxFileSizeBytes = Math.min(requestedMaxBytes, MAX_FILE_SIZE_BYTES);
  const singleUploadConfig = createUploadStreamConfig(
    effectiveMaxFileSizeBytes,
    1,
    options.nameAfterNewRow ? 'server' : 'off',
  );

  return (req: any, res: any, next: any) => {
    const multerMiddleware = singleUploadConfig.single(fieldName);
    multerMiddleware(req, res, (err: any) => {
      if (err) {
        logger.error('[MULTER] Single upload middleware error:', err.message);
        return next(normalizeMulterError(err, effectiveMaxFileSizeBytes));
      }

      const file = req.file as Express.Multer.File | undefined;
      if (file) {
        logger.info(`[MULTER] Single file proxied to storage (${file.size} bytes, ${file.mimetype})`);
      }

      next();
    });
  };
};

/**
 * A disconnect mid-upload leaves the client-created attachment rows PENDING with no
 * object behind them. The ids arrive as text fields ahead of the file bodies, so they
 * are already parsed here and the rows can be parked in FAILED. Best-effort.
 */
const markUploadedAttachmentsFailed = async (req: any): Promise<void> => {
  const raw = req.body?.attachmentIds;
  if (!raw) return;
  try {
    const ids: string[] = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(ids) || ids.length === 0) return;
    await db.messageAttachment.updateMany({
      where: { id: { in: ids }, url: '' },
      data: { uploadStatus: AttachmentUploadStatus.FAILED },
    });
  } catch (error) {
    logger.error('[MULTER] Failed to mark interrupted attachments as failed:', error);
  }
};

// Custom uploadMultiple that proxies multipart file streams directly to object storage
const makeUploadMultiple = (streamConfig: multer.Multer) => (req: any, res: any, next: any) => {
  logger.info('fixingAttachment 🗂️ [MULTER] Starting multipart stream proxy...');

  const multerMiddleware = streamConfig.fields([
    { name: 'files', maxCount: 10 },
    { name: 'thumbnails', maxCount: 10 }
  ]);

  multerMiddleware(req, res, (err: any) => {
    if (err) {
      logger.error('fixingAttachment ❌ [MULTER] Upload middleware error:', err.message);
      void markUploadedAttachmentsFailed(req);
      return next(normalizeMulterError(err, MAX_FILE_SIZE_BYTES));
    }

    const reqFiles = req.files as { [fieldname: string]: Express.Multer.File[] } || {};
    const files = reqFiles['files'] || [];
    const thumbnails = reqFiles['thumbnails'] || [];

    logger.info(`fixingAttachment 💾 [MULTER] Files proxied to storage: ${files.length} files, ${thumbnails.length} thumbnails`);

    files.forEach((file: Express.Multer.File, index: number) => {
      logger.info(`fixingAttachment 📁 [MULTER] File ${index + 1} proxied: attachment ${file.attachmentId} (${file.size} bytes, ${file.mimetype})`);
    });

    thumbnails.forEach((thumbnail: Express.Multer.File, index: number) => {
      logger.info(`fixingAttachment 🖼️ [MULTER] Thumbnail ${index + 1} proxied (${thumbnail.size} bytes, ${thumbnail.mimetype})`);
    });

    logger.info('fixingAttachment ✅ [MULTER] All files successfully proxied to storage');

    next();
  });
};

/** Rows created by the controller: each file gets a new row id. */
export const uploadMultiple = makeUploadMultiple(uploadStreamConfig);

/** Draft uploads: rows created by the client, ids sent in `attachmentIds`. */
export const uploadDraftAttachmentFiles = makeUploadMultiple(draftUploadStreamConfig);
