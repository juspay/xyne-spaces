import type { ProcessingResult } from "./types.js"
import type { FileStrategy } from "./strategies/BaseStrategy.js"
import { DocxStrategy } from "./strategies/DocxStrategy.js"
import { PdfJsStrategy } from "./strategies/PdfJsStrategy.js"
import { PlainTextStrategy } from "./strategies/PlainTextStrategy.js"
import { PptxStrategy } from "./strategies/PptxStrategy.js"
import { SpreadsheetStrategy } from "./strategies/SpreadsheetStrategy.js"
import { TextStrategy } from "./strategies/TextStrategy.js"

/**
 * A file's text chunks, by the pure parsers only: PDF text (pdf.js), Word, PowerPoint, spreadsheets and plain text. It
 * reads no database and calls nothing, so it can run next to the encryption service (the transformer). Unlike the
 * backend's FileProcessor there is no OCR (Docling, Gemini), image description or legacy Office conversion: a scanned
 * PDF or an image comes back with few or no chunks.
 *
 * `profile: 'text'` chunks the bytes as plain text whatever the type, as transcripts and canvases are indexed.
 */
export type ExtractOptions = { fileName: string; mimeType: string; profile?: "text" }

const MIME_STRATEGIES: Record<string, () => FileStrategy> = {
    "application/pdf": () => new PdfJsStrategy(),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": () => new DocxStrategy(),
    "application/vnd.ms-powerpoint": () => new PptxStrategy(),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": () => new PptxStrategy(),
    "application/vnd.ms-excel": () => new SpreadsheetStrategy(),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": () => new SpreadsheetStrategy(),
}

const EXTENSION_STRATEGIES: Record<string, () => FileStrategy> = {
    pdf: () => new PdfJsStrategy(),
    docx: () => new DocxStrategy(),
    pptx: () => new PptxStrategy(),
    ppt: () => new PptxStrategy(),
    xls: () => new SpreadsheetStrategy(),
    xlsx: () => new SpreadsheetStrategy(),
}

/** The parser for a file, by its type, else its extension; plain text for everything else, as the backend does. */
export function strategyFor({ fileName, mimeType, profile }: ExtractOptions): FileStrategy {
    if (profile === "text") {
        return new PlainTextStrategy()
    }
    const byMime = MIME_STRATEGIES[mimeType]
    if (byMime) {
        return byMime()
    }
    const extension = fileName.split(".").pop()?.toLowerCase() ?? ""
    const byExtension = EXTENSION_STRATEGIES[extension]
    if (byExtension) {
        return byExtension()
    }
    return new TextStrategy()
}

export function extractFile(buffer: Buffer, docId: string, options: ExtractOptions): Promise<ProcessingResult> {
    return strategyFor(options).parse(buffer, docId)
}
