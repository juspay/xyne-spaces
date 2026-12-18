import { createHash } from "crypto"
import { convertOfficeToPdf, OfficeConversionError } from "@xyne/transform/office-pdf"
import { logger } from "@/utils/logger"
import { storageService } from "@/services/storage"
import { isPreconditionFailed } from "@xyne/storage"

/**
 * Office-to-PDF conversion (LibreOffice) lives in @xyne/transform (the `officePdf` file transform,
 * which the encryption service runs on client-encrypted uploads). This is the plaintext path, used
 * while file encryption is off: the same conversion, with a content-addressed GCS cache in front.
 */
export { OfficeConversionError }

// Cached in GCS keyed on the content hash (this endpoint is stateless: content is the only key).
// Content-addressed and immutable, so entries never need to expire.
const GCS_CACHE_PREFIX = "office-conversion-cache"

async function readGcsCache(gcsPath: string): Promise<Buffer | null> {
    try {
        // getFileBuffer retries with backoff on a missing file (it's built
        // for "should exist, might not be finalized yet" reads) — pointless
        // delay on a genuine cache miss, so check existence first.
        const exists = await storageService.fileExists(gcsPath)
        if (!exists) return null
        return await storageService.getFileBuffer(gcsPath)
    } catch {
        return null
    }
}

async function writeGcsCache(gcsPath: string, buffer: Buffer, contentHash: string): Promise<void> {
    try {
        // Content-addressed, so a collision means another replica already
        // cached the identical bytes concurrently — not an error.
        await storageService.uploadFileV2(buffer, {
            path: gcsPath,
            contentType: "application/pdf",
            ifNotExists: true,
        })
    } catch (err) {
        if (isPreconditionFailed(err)) return
        logger.warn("[OfficeConversion] Failed to write GCS cache entry", {
            contentHash,
            error: err instanceof Error ? err.message : String(err),
        })
    }
}

// Pure function of the content — callers that need to know where a
// buffer's converted PDF lives in GCS (e.g. to point the async OCR
// scheduler's page-splitter at it directly) can compute this without
// re-running the conversion, since it's the exact path convertToPdf
// itself reads from/writes to below.
export function getConvertedPdfGcsPath(buffer: Buffer): string {
    const contentHash = createHash("sha256").update(buffer).digest("hex")
    return `${GCS_CACHE_PREFIX}/${contentHash}.pdf`
}

export async function convertToPdf(buffer: Buffer, originalFilename: string): Promise<Buffer> {
    const contentHash = createHash("sha256").update(buffer).digest("hex")
    const gcsPath = getConvertedPdfGcsPath(buffer)

    const gcsHit = await readGcsCache(gcsPath)
    if (gcsHit) {
        logger.info("[OfficeConversion] GCS cache hit", { contentHash })
        return gcsHit
    }

    const result = await convertOfficeToPdf(buffer, originalFilename)
    await writeGcsCache(gcsPath, result, contentHash)
    return result
}
