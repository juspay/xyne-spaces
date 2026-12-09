import {
  deriveWhatsAppChatName,
  pickWhatsAppChatFile,
  type WhatsAppExportNames,
} from '@xyne/shared';

/**
 * A WhatsApp export (.zip) opened here, in the browser, so its text and file names never reach
 * the server in plaintext: the files are staged one by one as client-encrypted uploads under
 * neutral names, and their real names travel as one encrypted field. Entries are read straight
 * from the file, one at a time (the zip's central directory, then each entry's bytes through the
 * browser's own decompression), so a gigabyte export is never held in memory whole.
 */

export type ZipEntry = {
  /** Its path in the archive. */
  path: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
};

const EOCD_SIGNATURE = 0x06054b50;
const EOCD64_LOCATOR_SIGNATURE = 0x07064b50;
const EOCD64_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
const ZIP64_MARK = 0xffffffff;
/** The end record (22 bytes) plus the longest comment a zip may carry. */
const EOCD_SEARCH_BYTES = 22 + 0xffff;

const bytesOf = async (file: Blob, start: number, end: number): Promise<DataView> =>
  new DataView(await file.slice(start, end).arrayBuffer());

const u64 = (view: DataView, at: number): number => Number(view.getBigUint64(at, true));

/** Where the central directory is, from the end record (or its ZIP64 form). */
async function centralDirectory(
  file: Blob,
): Promise<{ offset: number; size: number; entries: number }> {
  const tailStart = Math.max(0, file.size - EOCD_SEARCH_BYTES);
  const tail = await bytesOf(file, tailStart, file.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== EOCD_SIGNATURE) at -= 1;
  if (at < 0) throw new Error('This file is not a zip archive');
  let entries = tail.getUint16(at + 10, true);
  let size = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  if (offset === ZIP64_MARK || size === ZIP64_MARK || entries === 0xffff) {
    const locatorAt = tailStart + at - 20;
    const locator = await bytesOf(file, locatorAt, locatorAt + 20);
    if (locator.getUint32(0, true) !== EOCD64_LOCATOR_SIGNATURE)
      throw new Error('The zip archive is damaged (no ZIP64 end record)');
    const recordAt = u64(locator, 8);
    const record = await bytesOf(file, recordAt, recordAt + 56);
    if (record.getUint32(0, true) !== EOCD64_SIGNATURE)
      throw new Error('The zip archive is damaged (bad ZIP64 end record)');
    entries = u64(record, 32);
    size = u64(record, 40);
    offset = u64(record, 48);
  }
  return { offset, size, entries };
}

/** The ZIP64 extended sizes and offset of an entry whose 32-bit fields are full. */
function zip64Fields(extra: DataView, entry: ZipEntry): void {
  for (let at = 0; at + 4 <= extra.byteLength; ) {
    const id = extra.getUint16(at, true);
    const length = extra.getUint16(at + 2, true);
    if (id === 0x0001) {
      // Only the fields whose 32-bit value is full are present, in this order.
      let field = at + 4;
      if (entry.size === ZIP64_MARK) {
        entry.size = u64(extra, field);
        field += 8;
      }
      if (entry.compressedSize === ZIP64_MARK) {
        entry.compressedSize = u64(extra, field);
        field += 8;
      }
      if (entry.localHeaderOffset === ZIP64_MARK) entry.localHeaderOffset = u64(extra, field);
      return;
    }
    at += 4 + length;
  }
}

/** The archive's files (folders left out, and macOS's `__MACOSX` copies of resource forks). */
export async function readZipEntries(file: Blob): Promise<ZipEntry[]> {
  const { offset, size, entries } = await centralDirectory(file);
  const directory = await bytesOf(file, offset, offset + size);
  const decoder = new TextDecoder('utf-8');
  const out: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < entries; n += 1) {
    if (directory.getUint32(at, true) !== CENTRAL_SIGNATURE)
      throw new Error('The zip archive is damaged (bad directory entry)');
    const nameLength = directory.getUint16(at + 28, true);
    const extraLength = directory.getUint16(at + 30, true);
    const commentLength = directory.getUint16(at + 32, true);
    const path = decoder.decode(
      new Uint8Array(directory.buffer, directory.byteOffset + at + 46, nameLength),
    );
    const entry: ZipEntry = {
      path,
      method: directory.getUint16(at + 10, true),
      compressedSize: directory.getUint32(at + 20, true),
      size: directory.getUint32(at + 24, true),
      localHeaderOffset: directory.getUint32(at + 42, true),
    };
    zip64Fields(
      new DataView(directory.buffer, directory.byteOffset + at + 46 + nameLength, extraLength),
      entry,
    );
    if (!path.endsWith('/') && !path.startsWith('__MACOSX/')) out.push(entry);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

/** An entry's contents, decompressed as it streams out of the archive. */
export async function zipEntryBlob(file: Blob, entry: ZipEntry, type = ''): Promise<Blob> {
  const header = await bytesOf(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (header.getUint32(0, true) !== LOCAL_SIGNATURE)
    throw new Error(`The zip archive is damaged at ${entry.path}`);
  const start =
    entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = file.slice(start, start + entry.compressedSize);
  if (entry.method === STORED) return new Blob([data], { type });
  if (entry.method !== DEFLATED)
    throw new Error(`Unsupported compression in the zip archive (${entry.path})`);
  const blob = await new Response(
    data.stream().pipeThrough(new DecompressionStream('deflate-raw')),
  ).blob();
  return new Blob([blob], { type });
}

const baseName = (path: string): string => path.split('/').filter(Boolean).pop() ?? path;

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  avi: 'video/x-msvideo',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  mp3: 'audio/mpeg',
  pdf: 'application/pdf',
  vcf: 'text/vcard',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeOf = (name: string): string =>
  MIME_BY_EXTENSION[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** An opened export: its chat entry, its other files, and their names as the import reads them. */
export type OpenedWhatsAppExport = {
  archiveName: string;
  chatName: string | null;
  chat: ZipEntry;
  media: ZipEntry[];
};

export async function openWhatsAppExport(archive: File): Promise<OpenedWhatsAppExport> {
  const entries = await readZipEntries(archive);
  const chatPath = pickWhatsAppChatFile(entries.map(entry => entry.path));
  if (!chatPath) throw new Error('No WhatsApp chat .txt file found in the archive');
  const chat = entries.find(entry => entry.path === chatPath)!;
  return {
    archiveName: archive.name,
    chatName: deriveWhatsAppChatName(chat.path, archive.name),
    chat,
    media: entries.filter(entry => entry !== chat),
  };
}

/** One staging call's share of an export: a multipart body the API client encrypts file by file. */
export type StagingBatch = { form: FormData; files: number; bytes: number };

/** Media per staging call, and about how many bytes: each file is encrypted in memory before it is sent. */
const BATCH_FILES = 200;
const BATCH_BYTES = 64 * 1024 * 1024;

/**
 * The staging calls an export takes, in order: the first holds its chat (and starts the staged
 * export), the rest its media in batches. Every file goes under a neutral name; `names` (to be
 * encrypted by the API client) holds the real ones, in upload order. Built one batch at a time.
 */
export async function* stagingBatches(
  archive: File,
  opened: OpenedWhatsAppExport,
): AsyncGenerator<StagingBatch> {
  const first = new FormData();
  const names: WhatsAppExportNames = {
    archiveName: opened.archiveName,
    chatName: opened.chatName,
    files: [],
  };
  first.append(
    'chat',
    new File([await zipEntryBlob(archive, opened.chat, 'text/plain')], 'chat', {
      type: 'text/plain',
    }),
  );
  first.append('names', JSON.stringify(names));
  yield { form: first, files: 1, bytes: opened.chat.size };

  let batch: ZipEntry[] = [];
  let bytes = 0;
  const build = async (): Promise<StagingBatch> => {
    const form = new FormData();
    const batchNames: WhatsAppExportNames = { files: batch.map(entry => baseName(entry.path)) };
    for (const [index, entry] of batch.entries()) {
      const type = mimeOf(entry.path);
      form.append(
        'media',
        new File([await zipEntryBlob(archive, entry, type)], `media-${index}`, { type }),
      );
    }
    form.append('names', JSON.stringify(batchNames));
    const built = { form, files: batch.length, bytes };
    batch = [];
    bytes = 0;
    return built;
  };
  for (const entry of opened.media) {
    if (batch.length > 0 && (batch.length >= BATCH_FILES || bytes + entry.size > BATCH_BYTES))
      yield await build();
    batch.push(entry);
    bytes += entry.size;
  }
  if (batch.length > 0) yield await build();
}
