/**
 * Inbound PPTX (MS PowerPoint) attachment ingest.
 *
 * PPTX is an OPC zip of XML parts. Slide text lives in
 * `ppt/slides/slide<N>.xml`; speaker notes live in
 * `ppt/notesSlides/notesSlide<N>.xml`. We extract <a:t> runs from each in
 * slide order, render as markdown headings ("## Slide N"), and write a
 * single combined file to `.context/<name>.pptx.md`.
 *
 * This is text-only — we don't extract embedded images or charts. For
 * a goal that needs visual layout reasoning, the agent should still be
 * given keyframes or screenshots separately. For the common "summarize
 * the deck", "what does slide 7 say" use cases, text is plenty.
 *
 * Sibling of docx-attachment.ts, pdf-attachment.ts, xlsx-attachment.ts.
 */
import { BoundedZip, conversionFailure, ZipLimitError } from "./bounded-zip.js";
import { decodeXmlEntities, elements } from "./ooxml-text.js";
import { matchesAttachmentType, PPTX_ATTACHMENT } from "../attachment-types.js";

export function isPptxAttachment(fileName: string, mimeType?: string | null): boolean {
  return matchesAttachmentType(fileName, mimeType, PPTX_ATTACHMENT.mimeTypes, PPTX_ATTACHMENT.extensions);
}

const MAX_SLIDES = 200;          // refuse > 200-slide decks; will note in footer
const MAX_OUTPUT_CHARS = 200_000;

/** The visible run text (`<a:t>…</a:t>`), with white space collapsed. */
function extractRunText(xml: string): string {
  const runs: string[] = [];
  for (const { inner } of elements(xml, "a:t")) {
    const text = decodeXmlEntities(inner);
    if (text.trim().length > 0) runs.push(text);
  }
  return runs.join(" ").replace(/\s+/g, " ").trim();
}

function slideNumberOf(path: string): number {
  // ppt/slides/slide12.xml → 12
  const m = path.match(/slide(\d+)\.xml$/);
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
}

export async function pptxBufferToMarkdown(buf: Buffer, fileName: string): Promise<string> {
  try {
    const zip = await BoundedZip.open(buf);

    const slidePaths = zip.names
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
      .sort((a, b) => slideNumberOf(a) - slideNumberOf(b));

    if (slidePaths.length === 0) {
      return `<!-- [pptx-attachment] ${fileName} has no slides (ppt/slides/slide*.xml) — not a valid PPTX? -->\n`;
    }

    /** A part's text; undefined when the part is missing, empty or damaged. */
    const readText = async (part: string): Promise<string | undefined> => {
      try {
        const xml = (await zip.read(part))?.toString("utf8");
        return xml ? extractRunText(xml) : undefined;
      } catch (err) {
        if (err instanceof ZipLimitError) throw err;
        return undefined;
      }
    };

    const sections: string[] = [];
    const slidesToRender = slidePaths.slice(0, MAX_SLIDES);
    for (const path of slidesToRender) {
      const n = slideNumberOf(path);
      const body = await readText(path);
      const notesPart = `ppt/notesSlides/notesSlide${n}.xml`;
      const notes = zip.names.includes(notesPart) ? ((await readText(notesPart)) ?? "(could not be read)") : "";
      sections.push(
        `## Slide ${n}\n\n` +
          (body === undefined ? "_(this slide could not be read)_" : body || "_(no text on this slide)_") +
          (notes ? `\n\n_Speaker notes:_ ${notes}` : ""),
      );
    }

    let md = sections.join("\n\n---\n\n");
    if (slidePaths.length > MAX_SLIDES) {
      md += `\n\n<!-- [pptx-attachment] ${fileName} has ${slidePaths.length} slides; truncated to first ${MAX_SLIDES} -->\n`;
    }
    if (md.length > MAX_OUTPUT_CHARS) {
      md =
        md.slice(0, MAX_OUTPUT_CHARS) +
        `\n\n<!-- [pptx-attachment] truncated at ${MAX_OUTPUT_CHARS.toLocaleString()} chars for ${fileName} -->\n`;
    }
    return md;
  } catch (err) {
    return `<!-- [pptx-attachment] failed to convert ${fileName}: ${conversionFailure(err)} -->\n`;
  }
}
