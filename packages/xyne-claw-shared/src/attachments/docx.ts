/**
 * Inbound DOCX (MS Word) attachment ingest.
 *
 * Mammoth converts a DOCX buffer into markdown — headings, lists, tables,
 * inline formatting all preserved. Output is sibling-written to
 * `.context/<name>.docx.md` so the agent's Read tool sees it like every
 * other server-converted artefact (pdf.md, xlsx.md, video.md).
 *
 * Failures fall back to a short error stub rather than throwing — one bad
 * file shouldn't fail the whole /run.
 */
import mammoth from "mammoth";
import { checkZip, conversionFailure, ZIP_LIMITS, ZipLimitError } from "./bounded-zip.js";
import { docxToText } from "./office-text.js";
import { matchesAttachmentType, DOCX_ATTACHMENT } from "../attachment-types.js";

// Mammoth's bundled .d.ts only types `convertToHtml` / `extractRawText`,
// but the runtime exposes `convertToMarkdown` too (see node_modules/mammoth
// /lib/index.js — `exports.convertToMarkdown = convertToMarkdown`).
// We cast through `unknown` to call it without a type-system pretense
// that's it not there.
type MammothMarkdown = {
  convertToMarkdown: (input: { buffer: Buffer }, options: { convertImage: ReturnType<typeof mammoth.images.imgElement> }) => Promise<{
    value: string;
    messages: Array<{ type: string; message: string }>;
  }>;
};
const mammothMd = mammoth as unknown as MammothMarkdown;

/** Images are named by their alt text only: mammoth would write each one's whole data into the text, every time it is used. */
const convertImage = mammoth.images.imgElement(async () => ({ src: "" }));

export function isDocxAttachment(fileName: string, mimeType?: string | null): boolean {
  return matchesAttachmentType(fileName, mimeType, DOCX_ATTACHMENT.mimeTypes, DOCX_ATTACHMENT.extensions);
}

/** Cap on per-file markdown output so a 200-page contract doesn't drown
 *  the agent's context window. Truncated content gets a footer note. */
const MAX_MARKDOWN_CHARS = 200_000;

/**
 * Mammoth unpacks every part and builds an object for each XML element, over a kilobyte apiece. Its
 * XML parser searches the whole part again for every element name it hasn't met.
 */
const MAMMOTH_LIMITS = { ...ZIP_LIMITS, tags: 500_000, tagNames: 2_000 };

/** The file's bytes for mammoth, or the limit that keeps mammoth from converting it. */
async function forMammoth(buf: Buffer): Promise<Buffer | ZipLimitError> {
  try {
    return (await checkZip(buf, MAMMOTH_LIMITS)).file;
  } catch (err) {
    if (err instanceof ZipLimitError) return err;
    throw err;
  }
}

export async function docxBufferToMarkdown(buf: Buffer, fileName: string): Promise<string> {
  try {
    const checked = await forMammoth(buf);
    const tooLarge = checked instanceof ZipLimitError ? checked : undefined;
    const { value, messages } = checked instanceof ZipLimitError
      ? { value: (await docxToText(buf)) ?? "", messages: [] }
      : await mammothMd.convertToMarkdown({ buffer: checked }, { convertImage });
    let md = value.trim();
    if (md.length === 0) {
      if (tooLarge) throw tooLarge;
      return `<!-- [docx-attachment] ${fileName} converted to empty markdown — likely image-only or unparseable -->\n`;
    }
    if (md.length > MAX_MARKDOWN_CHARS) {
      md =
        md.slice(0, MAX_MARKDOWN_CHARS) +
        `\n\n<!-- [docx-attachment] truncated at ${MAX_MARKDOWN_CHARS.toLocaleString()} chars (full was ${md.length.toLocaleString()}) for ${fileName} -->\n`;
    }
    if (tooLarge) md += `\n\n<!-- [docx-attachment] ${fileName} is given as plain text, without its formatting. ${tooLarge.message} -->\n`;
    // Mammoth emits non-fatal warnings (unsupported style, missing image, etc.)
    // Surface only the count so the agent knows the conversion was lossy
    // without flooding the context with style names.
    if (messages.length > 0) {
      md += `\n\n<!-- [docx-attachment] mammoth flagged ${messages.length} warning(s) during conversion -->\n`;
    }
    return md;
  } catch (err) {
    return `<!-- [docx-attachment] failed to convert ${fileName}: ${conversionFailure(err)} -->\n`;
  }
}
