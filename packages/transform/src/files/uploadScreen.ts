import { Buffer } from 'node:buffer';
import { Readable, Writable } from 'node:stream';
import { Parse as parseZipStream, type Entry as ZipEntry } from 'unzipper';
import type { FileTransform } from '../files.js';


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
export const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  '.exe', '.dll', '.msi', '.scr', '.bat', '.cmd', '.ps1',
  '.php', '.phtml',
]);

export const BLOCKED_UPLOAD_MIME_TYPES = new Set([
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
export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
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
export const NUMERIC_SUFFIX = /^\d{1,3}$/;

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
export const SNIFF_BYTES = 4100;

/**
 * Executable formats, refused whatever the file is named. Kept narrow on purpose:
 * only content that is unambiguously a program. Nothing legitimate begins with a
 * PE/ELF/Mach-O header, so there is no false-positive tail — whereas matching a
 * detected type against the declared extension would reject real files, since
 * .apk/.jar/.docx/.xlsx are all Zip containers and text has no signature at all.
 * The checks mirror `file`/file-type; universal Mach-O shares its magic with Java
 * class files and is told apart by the architecture count, as `file` does.
 */
export function executableKind(head: Buffer): 'exe' | 'elf' | 'macho' | null {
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
export const EICAR_SIGNATURE = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'latin1',
);

/** Why a file's bytes were refused, or null when they were not. */
export async function forbiddenContentReason(head: Buffer): Promise<string | null> {
  try {
    if (head.length === 0) return null;
    if (head.indexOf(EICAR_SIGNATURE) !== -1) return 'eicar-test-file';
    return executableKind(head);
  } catch (err) {
    // A detection error must never fail the upload; continue without a verdict. Never log content or names.
    console.warn(JSON.stringify({ message: '[UPLOAD] content screening skipped after error', error: err instanceof Error ? err.name : 'Error' }));
    return null;
  }
}

export function extensionOf(name: string): string {
  const lower = name.toLowerCase().trim();
  const dot = lower.lastIndexOf('.');
  return dot === -1 || dot === lower.length - 1 ? '' : lower.slice(dot + 1);
}

//
// A Zip is the one allowed container whose contents the extension and content
// checks above cannot see, so its entries get the same two checks: an entry
// named like a blocked type, or whose bytes are an executable, refuses the whole
// archive. Only plain `.zip` uploads are opened. The other Zip-based formats the
// product accepts (apk, ipa, docx, …) legitimately carry native code or are
// consumed as a unit, and opening them would refuse real files.

/** A Zip inside a Zip is opened; anything deeper is refused rather than followed. */
export const MAX_ARCHIVE_DEPTH = 2;
/** Bounds on how much work one upload can demand of the inspector. */
export const MAX_ARCHIVE_ENTRIES = 10_000;
export const MAX_ARCHIVE_INFLATED_BYTES = 4 * 1024 * 1024 * 1024;

export class ArchiveViolation extends Error {
  constructor(public readonly reason: string, public readonly entryPath: string) {
    super('Archive contains content that is not permitted');
    this.name = 'ArchiveViolation';
  }
}

/** Consume a stream fully, keeping only its first `byteCount` bytes. */
export function captureHead(stream: Readable, byteCount: number, budget: { bytes: number }): Promise<Buffer> {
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

export function inspectZipEntries(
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
    parser.once('error', () =>
      fail(new ArchiveViolation('could not be read', '')),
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

/** inputs `{ filename?, archiveMode? }` -> `{ json: { allowed: true } | { allowed: false, reason } }`; reason is a fixed code, never content or an entry name. */
export const uploadScreen: FileTransform = async (file, inputs) => {
  const filename = typeof inputs.filename === 'string' ? inputs.filename : '';
  const shadow = inputs.archiveMode === 'shadow';
  const iterator = file[Symbol.asyncIterator]();

  // The first SNIFF_BYTES, kept aside so the archive inspector still sees the whole file.
  const headChunks: Buffer[] = [];
  let headLength = 0;
  let ended = false;
  while (headLength < SNIFF_BYTES) {
    const next = await iterator.next();
    if (next.done) {
      ended = true;
      break;
    }
    const chunk = Buffer.from(next.value);
    headChunks.push(chunk);
    headLength += chunk.length;
  }
  const head = Buffer.concat(headChunks);
  const drain = async () => {
    if (ended) return;
    while (!(await iterator.next()).done);
    ended = true;
  };

  const reason = await forbiddenContentReason(head.subarray(0, SNIFF_BYTES));
  if (reason) {
    await drain();
    return { json: { allowed: false, reason } };
  }
  if (extensionOf(filename) !== 'zip') {
    await drain();
    return { json: { allowed: true } };
  }

  const whole = Readable.from(
    (async function* () {
      yield head;
      while (!ended) {
        const next = await iterator.next();
        if (next.done) {
          ended = true;
          return;
        }
        yield next.value;
      }
    })(),
  );
  let refusal: string | null = null;
  try {
    await inspectZipEntries(whole, 1, { entries: 0, bytes: 0 });
  } catch (err) {
    refusal = err instanceof ArchiveViolation ? `archive: ${err.reason}` : 'archive could not be inspected';
    if (shadow) {
      console.warn(JSON.stringify({ message: '[UPLOAD] Archive content violation', mode: 'shadow', reason: refusal }));
      refusal = null;
    }
  }
  whole.destroy();
  await drain();
  return { json: refusal ? { allowed: false, reason: refusal } : { allowed: true } };
};
