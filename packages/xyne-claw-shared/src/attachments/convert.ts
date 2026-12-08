/**
 * Attachments to markdown: what the user attached, converted to text files the agent reads.
 * Moved from xyne-claw (attachment-ingest.ts) so claw-auth converts uploads before a run and
 * hands the text to the data plane; the claw pod never holds the upload.
 *
 * Ordering of `derivedContextFiles` is significant: text → xlsx → pdf → video → docx → pptx →
 * html → zip (the original order).
 */
import { isVideoAttachment } from "../attachment-types.js";
import { isXlsxAttachment, xlsxBufferToMarkdown } from "./xlsx.js";
import { isPdfAttachment, pdfBufferToMarkdown } from "./pdf.js";
import { isDocxAttachment, docxBufferToMarkdown } from "./docx.js";
import { isPptxAttachment, pptxBufferToMarkdown } from "./pptx.js";
import { isHtmlAttachment, htmlBufferToMarkdown } from "./html.js";
import { isZipAttachment, zipBufferToContextFiles } from "./zip.js";
import { isTextAttachment, normalizeAttachmentBase64 } from "./text.js";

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
  /** Raw PDF bytes kept alongside the extracted markdown. */
  pdfBuffers: Array<{ fileName: string; buf: Buffer }>;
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

// Types whose pipeline is identical: filter → decode → bufferToMarkdown →
// `{ path: <name><suffix>, content }`. html keeps the raw filename (suffix ""),
// the rest get a `.md` sibling.
const MD_CONVERTERS: ReadonlyArray<{
  match: (fileName: string, mimeType: string) => boolean;
  convert: (buf: Buffer, fileName: string) => Promise<string>;
  suffix: string;
}> = [
  { match: isXlsxAttachment, convert: xlsxBufferToMarkdown, suffix: ".md" },
  { match: isDocxAttachment, convert: docxBufferToMarkdown, suffix: ".md" },
  { match: isPptxAttachment, convert: pptxBufferToMarkdown, suffix: ".md" },
  { match: isHtmlAttachment, convert: htmlBufferToMarkdown, suffix: "" },
];

/**
 * Convert a single document buffer to markdown iff its type is convertible —
 * the one reusable "is this convertible + convert it" decision, shared by the
 * /run attachment pipeline above and skill-file materialization
 * (session-skills.ts). Returns null for unsupported types. Throws whatever
 * the underlying converter throws (corrupt file etc.) — callers decide
 * whether that is fatal (attachments) or skippable (skill files).
 */
export async function documentBufferToMarkdown(
  buf: Buffer,
  fileName: string,
  mimeType: string,
): Promise<string | null> {
  if (isPdfAttachment(fileName, mimeType)) return pdfBufferToMarkdown(buf, fileName);
  for (const c of MD_CONVERTERS) {
    if (c.match(fileName, mimeType)) return c.convert(buf, fileName);
  }
  return null;
}

async function convertAll(
  attachments: ResolvedAttachment[],
  convert: (buf: Buffer, fileName: string) => Promise<string>,
  suffix: string,
): Promise<ContextFile[]> {
  return Promise.all(
    attachments.map(async (a) => ({
      path: `${a.fileName}${suffix}`,
      content: await convert(decode(a), a.fileName),
    })),
  );
}

/**
 * Run every per-type pipeline over attachments whose bytes are in hand. Pure aside from
 * `log` calls (zip ingest summaries): no disk writes and no fetching. claw-auth converts what
 * the user attached before it reaches a run; the claw pod uses `documentBufferToMarkdown` for
 * skill files.
 */
export async function convertAttachments(
  all: ResolvedAttachment[],
  log: (message: string) => void,
  options: IngestAttachmentOptions = {},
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
  for (const a of unsupportedImages) {
    if (baseMime(a.mimeType) === "image/svg+xml" || /\.svg$/i.test(a.fileName)) {
      log(`Attachment ${a.fileName} (${a.mimeType}) not a model-supported image — surfaced as text (SVG markup).`);
    } else {
      log(`Attachment ${a.fileName} (${a.mimeType}) is an unsupported image type — dropped (providers accept only jpeg/png/gif/webp).`);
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
  const [xlsxDerived, docxDerived, pptxDerived, htmlDerived] = await Promise.all([
    convertAll(xlsxAttachments, xlsxBufferToMarkdown, ".md"),
    convertAll(docxAttachments, docxBufferToMarkdown, ".md"),
    convertAll(pptxAttachments, pptxBufferToMarkdown, ".md"),
    convertAll(htmlAttachments, htmlBufferToMarkdown, ""),
  ]);

  // PDF — markdown sibling AND retain raw bytes for fill-pdf-form / inspect.
  const pdfAttachments = all.filter((a) => isPdfAttachment(a.fileName, a.mimeType));
  const pdfBuffers: Array<{ fileName: string; buf: Buffer }> = [];
  const pdfDerived = await Promise.all(
    pdfAttachments.map(async (a) => {
      const buf = decode(a);
      pdfBuffers.push({ fileName: a.fileName, buf });
      return { path: `${a.fileName}.md`, content: await pdfBufferToMarkdown(buf, a.fileName) };
    }),
  );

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
  for (const a of zipAttachments) {
    const { files: entries, manifest } = await zipBufferToContextFiles(decode(a), a.fileName);
    const extractedCount = manifest.filter((m) => m.status === "extracted").length;
    const skippedCount = manifest.length - extractedCount;
    log(`Zip ingest: ${a.fileName} → extracted=${extractedCount} skipped=${skippedCount}`);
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
    pdfBuffers,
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
