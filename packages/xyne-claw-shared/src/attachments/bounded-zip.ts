/**
 * Reading zip archives (Office files are zips too) within limits. Sizes are counted from the
 * bytes that come out, because the sizes an archive states about itself can be wrong.
 */
import JSZip from "jszip";

const MB = 1024 * 1024;

export interface ZipLimits {
  entries: number;
  entryBytes: number;
  /** All entries read from one archive together. */
  totalBytes: number;
  /** XML elements in all entries together, and different names among them (checkZip only). */
  tags?: number;
  tagNames?: number;
}

export const ZIP_LIMITS: ZipLimits = { entries: 10_000, entryBytes: 50 * MB, totalBytes: 200 * MB };
/** ExcelJS builds every cell in memory, many times the size of the XML. */
export const WORKBOOK_LIMITS: ZipLimits = { ...ZIP_LIMITS, totalBytes: 100 * MB };

const sizeLabel = (bytes: number): string => (bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${bytes} bytes`);

const LIMIT_MESSAGES: Record<keyof ZipLimits, (limits: ZipLimits) => string> = {
  entries: (l) => `it holds more than ${l.entries.toLocaleString("en-US")} entries`,
  entryBytes: (l) => `a part of it is over ${sizeLabel(l.entryBytes)} when unpacked`,
  totalBytes: (l) => `it is over ${sizeLabel(l.totalBytes)} when unpacked`,
  tags: (l) => `it holds more than ${l.tags?.toLocaleString("en-US")} XML elements`,
  tagNames: (l) => `it uses more than ${l.tagNames?.toLocaleString("en-US")} different XML element names`,
};

export class ZipLimitError extends Error {
  constructor(readonly limit: keyof ZipLimits, limits: ZipLimits) {
    super(`This file is too large to read here: ${LIMIT_MESSAGES[limit](limits)}.`);
    this.name = "ZipLimitError";
  }
}

/** Why an attachment could not be converted, and where the rest of it may be. */
export function conversionFailure(err: unknown): string {
  if (err instanceof ZipLimitError) {
    return `${err.message} If the original is saved next to this file (the same name without the .md suffix), read it from there in pieces, for example with a script in the sandbox.`;
  }
  return err instanceof Error ? err.message : String(err);
}

const DIRECTORY_RECORD = 0x02014b50;
const DIRECTORY_END = Buffer.from("PK\x05\x06", "latin1");
const DIRECTORY_END_64 = Buffer.from("PK\x06\x06", "latin1");
const DIRECTORY_LOCATOR_64 = Buffer.from("PK\x06\x07", "latin1");

/**
 * Entries in the archive's directory, counted before JSZip builds an object for each; stops past
 * `max`. The directory is looked for as JSZip does (zipEntries.js readEndOfCentral), with its
 * 32-bit numbers, so that both read the same one; 0 where JSZip gives an error.
 */
function countEntries(buf: Buffer, max: number): number {
  const end = buf.lastIndexOf(DIRECTORY_END);
  if (end < 0 || end + 22 > buf.length) return 0;
  let size = buf.readInt32LE(end + 12);
  let start = buf.readInt32LE(end + 16);
  let after = 0;
  const usesZip64 = [4, 6, 8, 10].some((o) => buf.readUInt16LE(end + o) === 0xffff) || [12, 16].some((o) => buf.readUInt32LE(end + o) === 0xffffffff);
  if (usesZip64) {
    const locator = buf.lastIndexOf(DIRECTORY_LOCATOR_64);
    if (locator < 0 || locator + 20 > buf.length) return 0;
    let end64 = buf.readInt32LE(locator + 8);
    if (end64 < 0 || !buf.subarray(end64, end64 + 4).equals(DIRECTORY_END_64)) end64 = buf.lastIndexOf(DIRECTORY_END_64);
    if (end64 < 0 || end64 + 56 > buf.length) return 0;
    size = buf.readInt32LE(end64 + 40);
    start = buf.readInt32LE(end64 + 48);
    after = 20 + 12 + buf.readInt32LE(end64 + 4); // the locator, and the record itself
  }
  // Bytes before the archive move everything in it.
  let at = start + Math.max(0, end - (start + size + after));
  let count = 0;
  while (count <= max && at >= 0 && at + 46 <= buf.length && buf.readUInt32LE(at) === DIRECTORY_RECORD) {
    count++;
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return count;
}

/**
 * Some writers add a Zip64 directory record although the ordinary one holds the real numbers. JSZip
 * then takes the Zip64 record for bytes before the archive and finds nothing, so it is told to use it.
 */
function withZip64InUse(buf: Buffer): Buffer {
  const end = buf.lastIndexOf(DIRECTORY_END);
  if (end < 20 || end + 22 > buf.length || !buf.subarray(end - 20, end - 16).equals(DIRECTORY_LOCATOR_64)) return buf;
  const copy = Buffer.from(buf);
  copy.writeUInt16LE(0xffff, end + 10);
  return copy;
}

// In JSZip's API but missing from its types.
type StreamingEntry = JSZip.JSZipObject & { internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> };

export class BoundedZip {
  /** Bytes unpacked so far, including those of entries that were stopped. */
  private unpacked = 0;

  private constructor(
    private readonly zip: JSZip,
    private readonly limits: ZipLimits,
  ) {}

  /** Throws ZipLimitError for too many entries, and JSZip's error for a file that isn't a zip. */
  static async open(file: Buffer, limits: ZipLimits = ZIP_LIMITS): Promise<BoundedZip> {
    const buf = withZip64InUse(file);
    if (countEntries(buf, limits.entries) > limits.entries) throw new ZipLimitError("entries", limits);
    const zip = await JSZip.loadAsync(buf);
    if (Object.keys(zip.files).length > limits.entries) throw new ZipLimitError("entries", limits);
    return new BoundedZip(zip, limits);
  }

  /** Paths of the files in the archive (no folders). */
  get names(): string[] {
    return Object.keys(this.zip.files).filter((name) => !this.zip.files[name]!.dir);
  }

  /** Nothing more can be read once the archive's total is used up. */
  private get exhausted(): boolean {
    return this.unpacked > this.limits.totalBytes;
  }

  /** One file's bytes; undefined when the archive has no such file. */
  async read(name: string): Promise<Buffer | undefined> {
    const chunks: Uint8Array[] = [];
    const found = await this.unpack(name, (chunk) => chunks.push(chunk));
    return found ? Buffer.concat(chunks) : undefined;
  }

  /**
   * A sheet's XML; when it is over a limit, only up to its last complete row before that, or no row
   * once the archive's total is used up. Throws ZipLimitError when no such row is found.
   */
  async readSheet(name: string): Promise<{ xml: Buffer; cut: boolean } | undefined> {
    const chunks: Uint8Array[] = [];
    try {
      const found = await this.unpack(name, (chunk) => chunks.push(chunk));
      return found ? { xml: Buffer.concat(chunks), cut: false } : undefined;
    } catch (err) {
      if (!(err instanceof ZipLimitError)) throw err;
      if (chunks.length === 0) return { xml: Buffer.from("<worksheet><sheetData></sheetData></worksheet>"), cut: true };
      const xml = Buffer.concat(chunks);
      const prefix = /<([\w.-]+:)?worksheet[\s>]/.exec(xml.toString("latin1", 0, 100_000))?.[1] ?? "";
      const rowEnd = `</${prefix}row>`;
      const end = xml.lastIndexOf(rowEnd);
      if (end < 0) throw err;
      return { xml: Buffer.concat([xml.subarray(0, end + rowEnd.length), Buffer.from(`</${prefix}sheetData></${prefix}worksheet>`)]), cut: true };
    }
  }

  replace(name: string, content: Buffer | string): void {
    this.zip.file(name, content);
  }

  /** The archive with what was replaced. Other entries keep their packed bytes. */
  repack(): Promise<Buffer> {
    return this.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 1 } });
  }

  /** Unpacks one file, counting, without keeping its bytes. */
  async measure(name: string, onChunk: (chunk: Uint8Array) => void = () => {}): Promise<void> {
    await this.unpack(name, onChunk);
  }

  private unpack(name: string, onChunk: (chunk: Uint8Array) => void): Promise<boolean> {
    const entry = this.zip.file(name) as StreamingEntry | null;
    if (!entry) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      if (this.exhausted) {
        reject(new ZipLimitError("totalBytes", this.limits));
        return;
      }
      let size = 0;
      let stopped = false;
      const stream = entry.internalStream("uint8array");
      stream
        .on("data", (chunk) => {
          size += chunk.byteLength;
          this.unpacked += chunk.byteLength;
          // pause() takes effect at the next piece of input; what the current one still gives is only counted.
          if (stopped) return;
          const over = this.exhausted ? "totalBytes" : size > this.limits.entryBytes ? "entryBytes" : undefined;
          if (!over) {
            onChunk(chunk);
            return;
          }
          stopped = true;
          stream.pause();
          reject(new ZipLimitError(over, this.limits));
        })
        .on("error", reject)
        .on("end", () => resolve(true))
        .resume();
    });
  }
}

/** An opening tag as an XML parser takes it, or what a piece of a file ends with that can be the start of one. */
const OPENING_TAG = /<(?:([A-Za-z_:\x80-\xff][\w.:\-\x80-\xff]*)(?=[\s/>])|[\w.:\-\x80-\xff]*$)/g;

class TagCounter {
  private count = 0;
  private readonly names = new Set<string>();

  constructor(private readonly limits: ZipLimits) {}

  /** Counts for one entry, given piece by piece. A picture holds a few such bytes too, whose "names" don't count. */
  entry(name: string): (chunk: Uint8Array) => void {
    let isXml: boolean | undefined;
    return (chunk) => {
      const piece = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("latin1");
      isXml ??= /\.(?:xml|rels)$/i.test(name) || /^(?:\xef\xbb\xbf)?\s*</.test(piece);
      for (const [, tagName] of piece.matchAll(OPENING_TAG)) {
        this.count++;
        if (isXml && tagName && this.names.size <= (this.limits.tagNames ?? 0)) this.names.add(tagName);
      }
    };
  }

  get over(): "tags" | "tagNames" | undefined {
    const { tags = Infinity, tagNames = Infinity } = this.limits;
    return this.count > tags ? "tags" : this.names.size > tagNames ? "tagNames" : undefined;
  }
}

/** Parts of an Office file no reader here takes text from: pictures, fonts, files inside it. */
const WITHOUT_TEXT = /^\/?(?:(?:xl|word|ppt)\/(?:media|fonts|embeddings)\/|docProps\/thumbnail\.)/i;
const SHEET = /^\/?xl\/worksheets\/[^/]+\.xml$/i;

/**
 * For libraries that unpack a whole file themselves: throws ZipLimitError when it is over a limit.
 * They must be given `file`, which is what was read here: parts without text are empty in it, and
 * don't count, and the sheets named in `cut` end where a limit was reached (readSheet).
 */
export async function checkZip(buf: Buffer, limits: ZipLimits = ZIP_LIMITS): Promise<{ file: Buffer; cut: string[] }> {
  const zip = await BoundedZip.open(buf, limits);
  const counter = limits.tags === undefined && limits.tagNames === undefined ? undefined : new TagCounter(limits);
  const cut: string[] = [];
  let replaced = false;
  // Sheets last: they can be cut to what the other parts leave.
  for (const name of [...zip.names.filter((n) => !SHEET.test(n)), ...zip.names.filter((n) => SHEET.test(n))]) {
    try {
      if (WITHOUT_TEXT.test(name)) {
        zip.replace(name, "");
        replaced = true;
      } else if (SHEET.test(name)) {
        const sheet = await zip.readSheet(name);
        if (sheet?.cut) {
          zip.replace(name, sheet.xml);
          cut.push(name.replace(/^\//, ""));
        }
      } else await zip.measure(name, counter?.entry(name));
    } catch (err) {
      // A damaged entry is the library's to report, if it reads that entry at all.
      if (err instanceof ZipLimitError) throw err;
    }
    if (counter?.over) throw new ZipLimitError(counter.over, limits);
  }
  return { file: replaced || cut.length > 0 ? await zip.repack() : withZip64InUse(buf), cut };
}
