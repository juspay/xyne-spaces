// Main processor
export { FileProcessor, isSupportedMimeType, SUPPORTED_MIME_TYPES } from "./FileProcessor.js"

// Types
export type { ProcessingResult, StrategyConfig, ChunkMetadata } from "./types.js"

// Strategies
export {
    BaseStrategy,
    TextStrategy,
    PdfJsStrategy,
    DocxStrategy,
    SpreadsheetStrategy,
    DoclingStrategy,
} from "./strategies/index.js"

// Docling Service
export { DoclingService } from "./DoclingService.js"

// PDF fallback ladder (OCR/Docling/PdfJs)
export * from "./PdfFallbackProcessor.js"
