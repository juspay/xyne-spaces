/**
 * Attachments to markdown: what the user attached, converted to text files the agent reads.
 * Moved from xyne-claw (attachment-ingest.ts) so claw-auth converts uploads before a run and
 * hands the text to the data plane; the claw pod never holds the upload.
 *
 * Ordering of `derivedContextFiles` is significant: text → xlsx → pdf → video → docx → pptx →
 * html → zip (the original order).
 */
import {
  isDocxAttachment,
  isHtmlAttachment,
  isPdfAttachment,
  isPptxAttachment,
  isVideoAttachment,
  isXlsxAttachment,
  isZipAttachment,
} from "../attachment-types.js";
import { mimeForLog } from "../log-fields.js";
import { readFailure, readFile, withReaderCall } from "../reader/index.js";
import { htmlBufferToMarkdown } from "./html.js";
import { isTextAttachment, normalizeAttachmentBase64 } from "./text.js";
import type { ZipContents } from "./zip.js";

/** A raw attachment: base64 `data`, or a `gcsRef` its holder resolves first. */
export interface AttachmentInput {
  fileName: string;
  mimeType: string;
  data?: string;
  gcsRef?: string;
  sizeBytes?: number;
}

/** An attachment whose bytes are in hand. */
export interface ResolvedAttachment extends AttachmentInput {
  data: string;
}

export interface TextAttachmentFile {
  path: string;
  content: string;
  fileName: string;
  mimeType: string;
}

export interface ContextFile {
  path: string;
  content: string;
}

/** A video frame for the prompt (none: videos aren't processed). */
export interface VideoKeyframe {
  data: string;
  mimeType: string;
}

export interface IngestedAttachments {
  /** Markdown/context files, in shadow-order (see module header). */
  derivedContextFiles: ContextFile[];
  xlsxBuffers: Array<{ fileName: string; buf: Buffer }>;
  videoKeyframes: VideoKeyframe[];
  /** Raw recordings retained only for /record-skill's sandbox analyzer. */
  videoBuffers: Array<{ fileName: string; mimeType: string; buf: Buffer }>;
  /** Per-type attachment lists the prompt-builder references by name. */
  imageAttachments: ResolvedAttachment[];
  textAttachments: TextAttachmentFile[];
  xlsxAttachments: ResolvedAttachment[];
  pdfAttachments: ResolvedAttachment[];
  docxAttachments: ResolvedAttachment[];
  pptxAttachments: ResolvedAttachment[];
  htmlAttachments: ResolvedAttachment[];
  videoAttachments: ResolvedAttachment[];
}

export interface IngestAttachmentOptions {
  /** Keep videos raw for the sandbox-backed /record-skill analyzer. */
  deferVideoProcessing?: boolean;
}

// The image media types every LLM provider (Anthropic/OpenAI/LiteLLM) accepts
// as an inline image block. Anything else — image/svg+xml, image/bmp,
// image/tiff, image/heic … — must NOT be sent as an image (see ingestAttachments).
const SUPPORTED_MODEL_IMAGE_MIME: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

/** Decode an attachment's base64 payload to bytes (handles data-URI prefixes). */
function decode(a: ResolvedAttachment): Buffer {
  return Buffer.from(normalizeAttachmentBase64(a.data), "base64");
}

/** Decode a text attachment to a UTF-8 string, stripping a leading BOM. */
function decodeTextAttachment(data: string): string {
  const decoded = Buffer.from(normalizeAttachmentBase64(data), "base64").toString("utf8");
  return decoded.charCodeAt(0) === 0xfeff ? decoded.slice(1) : decoded;
}

const READ_KINDS = [
  { match: isPdfAttachment, kind: "pdf" },
  { match: isXlsxAttachment, kind: "xlsx" },
  { match: isDocxAttachment, kind: "docx" },
  { match: isPptxAttachment, kind: "pptx" },
] as const;

/** How long the files of one message may take together, waiting for their turn included. */
const MESSAGE_READ_MS = 60_000;

/**
 * A document's text as markdown, read in a process of its own (reader/), or null for a type that
 * isn't converted. Never throws: a file that can't be read gives a sentence that says so.
 */
export async function documentBufferToMarkdown(
  buf: Buffer,
  fileName: string,
  mimeType: string,
): Promise<string | null> {
  const kind = READ_KINDS.find((k) => k.match(fileName, mimeType))?.kind;
  if (kind) return readDocument(kind, buf, fileName);
  return isHtmlAttachment(fileName, mimeType) ? htmlBufferToMarkdown(buf, fileName) : null;
}

type DocumentKind = (typeof READ_KINDS)[number]["kind"];

async function readDocument(kind: DocumentKind, buf: Buffer, fileName: string): Promise<string> {
  try {
    return await readFile(kind, fileName, buf);
  } catch (err) {
    return `# ${fileName}\n\n_(${readFailure(err)})_\n`;
  }
}

/** `attachments` as markdown, one after the other: a person has one place. */
async function convertAll(attachments: ResolvedAttachment[], kind: DocumentKind): Promise<ContextFile[]> {
  const out: ContextFile[] = [];
  for (const a of attachments) out.push({ path: `${a.fileName}.md`, content: await readDocument(kind, decode(a), a.fileName) });
  return out;
}

/**
 * Run every per-type pipeline over attachments whose bytes are in hand. Pure aside from
 * `log` calls (zip ingest summaries): no disk writes and no fetching. claw-auth converts what
 * the user attached before it reaches a run; the claw pod uses `documentBufferToMarkdown` for
 * skill files.
 */
export function convertAttachments(
  all: ResolvedAttachment[],
  log: (message: string) => void,
  options: IngestAttachmentOptions = {},
): Promise<IngestedAttachments> {
  return withReaderCall({ signal: AbortSignal.timeout(MESSAGE_READ_MS) }, () => convertEach(all, log, options));
}

async function convertEach(
  all: ResolvedAttachment[],
  log: (message: string) => void,
  options: IngestAttachmentOptions,
): Promise<IngestedAttachments> {
  // Only mime types every LLM provider accepts as an image block may be sent as
  // one. A single unsupported media_type (e.g. image/svg+xml) makes the provider
  // reject the WHOLE request with a 400 — and because the block is then baked
  // into the persisted conversation history, EVERY retry and EVERY fallback
  // provider re-sends it and 400s too, poisoning the thread permanently (prod
  // 2026-08-24: an attached .svg took xyne-spaces-architect down until the
  // session archive was purged). So classify strictly and route the rest away
  // from image content.
  const baseMime = (m: string): string => m.split(";")[0]!.trim().toLowerCase();
  const isModelImage = (a: AttachmentInput): boolean =>
    SUPPORTED_MODEL_IMAGE_MIME.has(baseMime(a.mimeType));
  const imageAttachments = all.filter(isModelImage);

  // image/* attachments the providers can't render. SVG is XML text, so surface
  // it as a readable text attachment (the agent reads the markup); any other
  // unsupported raster type is dropped with a warning rather than 400-ing the
  // run, since we can't rasterize it here.
  const unsupportedImages = all.filter(
    (a) => a.mimeType.startsWith("image/") && !isModelImage(a),
  );
  const svgAsText: TextAttachmentFile[] = unsupportedImages
    .filter((a) => baseMime(a.mimeType) === "image/svg+xml" || /\.svg$/i.test(a.fileName))
    .map((a) => ({
      path: a.fileName,
      content: decodeTextAttachment(a.data),
      fileName: a.fileName,
      mimeType: "text/plain",
    }));
  for (const [i, a] of unsupportedImages.entries()) {
    const which = `Image ${i + 1} (${mimeForLog(a.mimeType)}, ${a.data.length} base64 chars)`;
    if (baseMime(a.mimeType) === "image/svg+xml" || /\.svg$/i.test(a.fileName)) {
      log(`${which} not a model-supported image — surfaced as text (SVG markup).`);
    } else {
      log(`${which} is an unsupported image type — dropped (providers accept only jpeg/png/gif/webp).`);
    }
  }

  const textAttachments: TextAttachmentFile[] = [
    ...all
      .filter((a) => isTextAttachment(a.fileName, a.mimeType))
      .map((a) => ({
        path: a.fileName,
        content: decodeTextAttachment(a.data),
        fileName: a.fileName,
        mimeType: a.mimeType,
      })),
    ...svgAsText,
  ];

  // Simple markdown converters (xlsx/docx/pptx/html). Every list is returned by
  // name: the prompt-builder needs them to advertise the derived `.context/`
  // paths, and a type missing from that block is invisible to the agent even
  // though its markdown sibling is on disk.
  const xlsxAttachments = all.filter((a) => isXlsxAttachment(a.fileName, a.mimeType));
  const xlsxBuffers = xlsxAttachments.map((a) => ({ fileName: a.fileName, buf: decode(a) }));
  const docxAttachments = all.filter((a) => isDocxAttachment(a.fileName, a.mimeType));
  const pptxAttachments = all.filter((a) => isPptxAttachment(a.fileName, a.mimeType));
  const htmlAttachments = all.filter((a) => isHtmlAttachment(a.fileName, a.mimeType));
  const pdfAttachments = all.filter((a) => isPdfAttachment(a.fileName, a.mimeType));
  const xlsxDerived = await convertAll(xlsxAttachments, "xlsx");
  const docxDerived = await convertAll(docxAttachments, "docx");
  const pptxDerived = await convertAll(pptxAttachments, "pptx");
  const pdfDerived = await convertAll(pdfAttachments, "pdf");
  // HTML stays as it is.
  const htmlDerived = await Promise.all(htmlAttachments.map(async (a) => ({ path: a.fileName, content: await htmlBufferToMarkdown(decode(a), a.fileName) })));

  // Video — narrative file + keyframes for the prompt.
  const videoAttachments = all.filter((a) => isVideoAttachment(a.fileName, a.mimeType));
  const videoKeyframes: VideoKeyframe[] = [];
  const videoBuffers: Array<{ fileName: string; mimeType: string; buf: Buffer }> = [];
  const videoDerived = await Promise.all(
    videoAttachments.map(async (a) => {
      const buf = decode(a);
      if (options.deferVideoProcessing) {
        videoBuffers.push({ fileName: a.fileName, mimeType: a.mimeType, buf });
        return {
          path: `${a.fileName}.video.md`,
          content:
            `# Recording: ${a.fileName}\n\n` +
            `This recording is staged for the sandbox-backed \`analyze-skill-recording\` tool.\n`,
        };
      }
      // Not processed: frames would be extracted from the plain video on this pod.
      return {
        path: `${a.fileName}.video.md`,
        content: `# Video: ${a.fileName}\n\nVideo attachments aren't supported. Ask the user to describe what it shows.\n`,
      };
    }),
  );
  if (videoAttachments.length > 0) {
    log(`Video ingest: ${videoAttachments.length} video(s) → ${videoKeyframes.length} keyframe(s) + narrative(s)`);
  }

  // ZIP — unzip and fan each entry into a namespaced context file. Sequential
  // (not Promise.all) to bound peak memory across large archives.
  const zipAttachments = all.filter((a) => isZipAttachment(a.fileName, a.mimeType));
  const zipDerived: ContextFile[] = [];
  for (const [i, a] of zipAttachments.entries()) {
    const bytes = decode(a);
    let contents: ZipContents;
    try {
      contents = await readFile("zip", a.fileName, bytes);
    } catch (err) {
      zipDerived.push({ path: `${a.fileName}/_MANIFEST.md`, content: `# Archive: ${a.fileName}\n\n${readFailure(err)}\n` });
      continue;
    }
    const { files: entries, manifest } = contents;
    const extractedCount = manifest.filter((m) => m.status === "extracted").length;
    const skippedCount = manifest.length - extractedCount;
    log(`Zip ingest: zip ${i + 1} (${bytes.length} bytes) → extracted=${extractedCount} skipped=${skippedCount}`);
    for (const e of entries) {
      zipDerived.push({ path: `${a.fileName}/${e.path}`, content: e.content });
    }
  }

  const derivedContextFiles: ContextFile[] = [
    ...textAttachments.map(({ path, content }) => ({ path, content })),
    ...xlsxDerived,
    ...pdfDerived,
    ...videoDerived,
    ...docxDerived,
    ...pptxDerived,
    ...htmlDerived,
    ...zipDerived,
  ];

  return {
    derivedContextFiles,
    xlsxBuffers,
    videoKeyframes,
    videoBuffers,
    imageAttachments,
    textAttachments,
    xlsxAttachments,
    pdfAttachments,
    docxAttachments,
    pptxAttachments,
    htmlAttachments,
    videoAttachments,
  };
}
