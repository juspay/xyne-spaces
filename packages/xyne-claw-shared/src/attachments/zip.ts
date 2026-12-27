/**
 * Inbound ZIP archive ingest.
 *
 * Unzips the archive entry-by-entry, dispatches each entry through the
 * same per-type pipeline used at the top level (text/json/csv/yaml/xml/log,
 * pdf, xlsx, docx, pptx, html), and emits a list of derived context files
 * the caller writes under `.context/<zipName>/<entry-path>`.
 *
 * Hard safety caps to prevent zip-bombs / runaway parsing:
 *   - MAX_ENTRIES         200          stop after this many files
 *   - MAX_PER_ENTRY_BYTES  50 MB        skip oversized entries
 *   - MAX_TOTAL_BYTES     200 MB        stop reading after the running total
 *   - MAX_ENTRY_TEXT_BYTES  2 MB        cut each entry's text, as claw-auth would
 *   - MAX_TEXT_BYTES       10 MB        skip entries once their text adds up to it
 *   - MAX_CONVERT_MS       20 s        skip entries after it, before the reader's own limit
 *   - NO recursion        nested .zip entries are skipped (logged in manifest)
 *
 * Unsupported entry types (binary blobs we can't ingest, images, audio,
 * exe, etc.) are listed in the manifest but their contents are not
 * extracted. A summary manifest is always emitted as the first file so the
 * agent knows what was inside without having to enumerate the dir.
 *
 * Returns derived files relative to the archive root — the caller
 * namespaces them under the archive's own filename via `<zipName>/<path>`.
 */
import JSZip from "jszip";
import {
  isDocxAttachment,
  isHtmlAttachment,
  isPdfAttachment,
  isPptxAttachment,
  isXlsxAttachment,
  TEXT_LIKE_ATTACHMENT,
} from "../attachment-types.js";
import { pdfBufferToMarkdown } from "./pdf.js";
import { xlsxBufferToMarkdown } from "./xlsx.js";
import { docxBufferToMarkdown } from "./docx.js";
import { pptxBufferToMarkdown } from "./pptx.js";
import { htmlBufferToMarkdown } from "./html.js";

const MAX_ENTRIES = 200;
const MAX_PER_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_ENTRY_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_CONVERT_MS = 20_000;

const TEXT_LIKE_EXTENSIONS = TEXT_LIKE_ATTACHMENT.extensions;

function isTextLikeByName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return TEXT_LIKE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

/** Safe-ish path: drop absolute roots, parent traversal, leading dots. */
function sanitizeEntryPath(p: string): string | null {
  const parts = p.split(/[/\\]+/).filter(Boolean);
  const cleaned: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "..") return null;
    if (/^[a-zA-Z]:$/.test(part)) return null; // Windows drive
    cleaned.push(part);
  }
  if (cleaned.length === 0) return null;
  return cleaned.join("/");
}

export interface DerivedZipFile {
  /** Relative path under the archive root — caller prefixes with archive name. */
  path: string;
  content: string;
}

export interface ZipManifestEntry {
  path: string;
  bytes: number;
  status: "extracted" | "skipped-binary" | "skipped-nested-zip" | "skipped-oversize" | "skipped-time" | "skipped-error";
  outputPath?: string;
  reason?: string;
}

export interface ZipContents {
  files: DerivedZipFile[];
  manifest: ZipManifestEntry[];
}

/** An entry unpacked, or null as soon as it is over `max` bytes. */
function unpack(entry: JSZip.JSZipObject, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = entry.nodeStream();
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) return void chunks.push(chunk);
      stream.pause();
      resolve(null);
    });
  });
}

/** `text` within `max` bytes; a cut says so. */
function cutText(text: string, max: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return text;
  // On a character boundary: a split last character is dropped.
  const kept = bytes.subarray(0, max).toString("utf8").replace(/\uFFFD$/, "");
  return `${kept}\n\n[Truncated: this file is ${bytes.length} bytes; only the first ${max} are kept.]`;
}

/**
 * Unzip and convert every supported entry. Returns:
 *   - files:    list of `{path, content}` (the manifest is index 0)
 *   - manifest: rich per-entry record (for logging upstream)
 *
 * Never throws — archive-level failures produce a single error stub manifest.
 */
export async function zipBufferToContextFiles(
  buf: Buffer,
  archiveFileName: string,
): Promise<ZipContents> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch (err) {
    const stub: DerivedZipFile = {
      path: `_MANIFEST.md`,
      content: `# Archive: ${archiveFileName}\n\nFailed to open: ${err instanceof Error ? err.message : String(err)}\n`,
    };
    return { files: [stub], manifest: [] };
  }

  const manifest: ZipManifestEntry[] = [];
  const files: DerivedZipFile[] = [];
  let totalBytes = 0;
  let textBytes = 0;
  let entriesProcessed = 0;
  const from = performance.now();

  // Stable iteration order — sort entries by path.
  const allEntries: { path: string; entry: JSZip.JSZipObject }[] = [];
  zip.forEach((p, e) => { if (!e.dir) allEntries.push({ path: p, entry: e }); });
  allEntries.sort((a, b) => a.path.localeCompare(b.path));

  for (const { path: rawPath, entry } of allEntries) {
    if (entriesProcessed >= MAX_ENTRIES) {
      manifest.push({ path: rawPath, bytes: 0, status: "skipped-oversize", reason: `entry cap (${MAX_ENTRIES}) reached` });
      continue;
    }
    const safe = sanitizeEntryPath(rawPath);
    if (!safe) {
      manifest.push({ path: rawPath, bytes: 0, status: "skipped-error", reason: "unsafe path (absolute or traversal)" });
      continue;
    }

    // Detect type by name first — saves a buffer read for unsupported files.
    const lowerName = safe.toLowerCase();
    if (lowerName.endsWith(".zip")) {
      manifest.push({ path: safe, bytes: 0, status: "skipped-nested-zip", reason: "nested archives are not expanded" });
      continue;
    }
    const isText = isTextLikeByName(safe);
    const isPdf = isPdfAttachment(safe, "");
    const isXlsx = isXlsxAttachment(safe, "");
    const isDocx = isDocxAttachment(safe, "");
    const isPptx = isPptxAttachment(safe, "");
    const isHtml = isHtmlAttachment(safe, "");
    const supported = isText || isPdf || isXlsx || isDocx || isPptx || isHtml;

    if (!supported) {
      manifest.push({ path: safe, bytes: 0, status: "skipped-binary", reason: "unsupported type" });
      continue;
    }

    if (textBytes >= MAX_TEXT_BYTES) {
      manifest.push({ path: safe, bytes: 0, status: "skipped-oversize", reason: `text cap (${MAX_TEXT_BYTES.toLocaleString()} bytes) reached` });
      continue;
    }

    if (performance.now() - from > MAX_CONVERT_MS) {
      manifest.push({ path: safe, bytes: 0, status: "skipped-time", reason: `reading the archive took more than ${MAX_CONVERT_MS / 1000} seconds` });
      continue;
    }

    let entryBuf: Buffer;
    try {
      const left = MAX_TOTAL_BYTES - totalBytes;
      const unpacked = await unpack(entry, Math.min(MAX_PER_ENTRY_BYTES, left));
      if (!unpacked) {
        const reason = left < MAX_PER_ENTRY_BYTES ? `total cap (${MAX_TOTAL_BYTES.toLocaleString()} bytes) would be exceeded` : `> ${MAX_PER_ENTRY_BYTES.toLocaleString()} bytes per-entry cap`;
        manifest.push({ path: safe, bytes: 0, status: "skipped-oversize", reason });
        continue;
      }
      entryBuf = unpacked;
      totalBytes += unpacked.byteLength;
    } catch (err) {
      manifest.push({ path: safe, bytes: 0, status: "skipped-error", reason: err instanceof Error ? err.message : String(err) });
      continue;
    }

    try {
      let outPath: string;
      let content: string;
      if (isText) {
        // Text-like → keep extension, raw content.
        outPath = safe;
        content = entryBuf.toString("utf8");
        if (content.charCodeAt(0) === 0xFEFF) content = content.slice(1);
      } else if (isPdf) {
        outPath = `${safe}.md`;
        content = await pdfBufferToMarkdown(entryBuf, safe);
      } else if (isXlsx) {
        outPath = `${safe}.md`;
        content = await xlsxBufferToMarkdown(entryBuf, safe);
      } else if (isDocx) {
        outPath = `${safe}.md`;
        content = await docxBufferToMarkdown(entryBuf, safe);
      } else if (isPptx) {
        outPath = `${safe}.md`;
        content = await pptxBufferToMarkdown(entryBuf, safe);
      } else if (isHtml) {
        outPath = safe;
        content = await htmlBufferToMarkdown(entryBuf, safe);
      } else {
        // Defensive: the supported-flag block above is exhaustive, so this
        // branch is unreachable. Keep it for future-proofing if a new
        // detector is added but the dispatch is forgotten.
        continue;
      }
      content = cutText(content, Math.min(MAX_ENTRY_TEXT_BYTES, MAX_TEXT_BYTES - textBytes));
      textBytes += Buffer.byteLength(content);
      files.push({ path: outPath, content });
      manifest.push({ path: safe, bytes: entryBuf.byteLength, status: "extracted", outputPath: outPath });
      entriesProcessed += 1;
    } catch (err) {
      manifest.push({ path: safe, bytes: entryBuf.byteLength, status: "skipped-error", reason: err instanceof Error ? err.message : String(err) });
    }
  }

  // Manifest first — gives the agent a directory at a glance.
  const manifestMd = buildManifestMd(archiveFileName, manifest);
  files.unshift({ path: `_MANIFEST.md`, content: manifestMd });
  return { files, manifest };
}

function buildManifestMd(archiveFileName: string, manifest: ZipManifestEntry[]): string {
  const lines: string[] = [
    `# Archive: ${archiveFileName}`,
    "",
    `Entries: ${manifest.length}`,
    "",
    "| Status | Path | Size | Output / Reason |",
    "| --- | --- | --- | --- |",
  ];
  for (const m of manifest) {
    const sizeKb = m.bytes > 0 ? `${Math.max(1, Math.round(m.bytes / 1024))} KB` : "—";
    const tail = m.status === "extracted" ? (m.outputPath ?? "") : (m.reason ?? "");
    lines.push(`| ${m.status} | \`${m.path}\` | ${sizeKb} | ${tail} |`);
  }
  return lines.join("\n") + "\n";
}
