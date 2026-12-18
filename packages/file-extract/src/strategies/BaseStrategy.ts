import type { ProcessingResult } from "../types.js"

/** A file format's parser: bytes in, text chunks out. Pure: no database, no network. */
export interface FileStrategy {
    parse(buffer: Buffer, vespaDocId: string): Promise<ProcessingResult>
    getName(): string
}

export abstract class BaseStrategy implements FileStrategy {
    abstract parse(buffer: Buffer, vespaDocId: string): Promise<ProcessingResult>
    abstract getName(): string
}
