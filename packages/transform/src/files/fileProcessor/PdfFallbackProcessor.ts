// Backward-compat shim — the implementation moved to src/common/pdf/pdfProcessor.ts
// (mirrors xyne-search's server/common/pdf/pdfProcessor.ts structure).
export {
  PdfProcessor as PdfFallbackProcessor,
  PdfPageCountExceededError,
  PDF_PROCESSING_METHOD,
} from './pdf/pdfProcessor.js'
export type {
  PdfProcessingMethod,
  DoclingStagedPart,
  DoclingStagedParts,
  DoclingPageChunk,
  DoclingPageChunkResult,
  LoadedPdfDocument,
} from './pdf/pdfProcessor.js'
