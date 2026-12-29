import type { CanvasBlob } from '@xyne/crypto/canvasBlob';
import { UnreadableString, vespaLabeledTextTemplate } from '@xyne/spec';
import { config } from '@/config/env';
import { getEncryptionProvider, ProviderRequestError } from '@/services/encryption/provider';
import { indexesBehindEncryption } from '@/services/encryption/transformForRecipient';
import { composeIndexValues } from '@/services/encryption/unreadableBuilder';
import type { CanvasIndexChunksResult, ExtractFileInput, ExtractFileResult } from '@/services/encryption/types';
import type { ProcessingResult } from '@/services/fileProcessor/types';
import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { logger } from '@/utils/logger';
import { textForIndex } from '@/vespa/indexText';
import type { VespaFileDocument } from '@/vespa/src/types';
import { TextStrategy } from '@/zero/vespa-injection/strategies/TextStrategy';

/*
 * A file document's content: the part of a file mapper that reads storage and the encryption service, never the
 * database. The mappers (zero/vespa-injection/core/mapper.ts) build the rest from the database and name the content
 * here (FileContentSource); applyFileContent fills it in. In process when indexing runs in one network; in the
 * orchestrator, in the indexing network, when the worker pushes the mapped document there.
 */

const MAX_INDEXABLE_OBJECT_BYTES = 100 * 1024 * 1024;
/** How often an extraction is tried again while the encryption service or the transformer is down (a restarting pod). */
const EXTRACT_RETRIES = 3;
const EXTRACT_RETRY_DELAY_MS = 10_000;

type ObjectSizeReader = { headObject(path: string): Promise<{ size?: number } | null> };

export const toStorageKey = (key: string, label: string): string => {
  const trimmed = key.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.split('/').some((s) => s === '..' || s === '.')) {
    throw new Error(`${label}: refusing storage key "${trimmed}"`);
  }
  return trimmed;
};

const assertIndexableSize = async (storage: ObjectSizeReader, key: string, label: string): Promise<void> => {
  const info = await storage.headObject(key);
  if (!info) throw new Error(`${label}: object ${key} not found`);
  if (info.size != null && info.size > MAX_INDEXABLE_OBJECT_BYTES) {
    throw new Error(`${label}: object ${key} is ${info.size} bytes, above the ${MAX_INDEXABLE_OBJECT_BYTES} byte indexing limit`);
  }
};

/**
 * A stored file's text chunks and its size. Behind encryption (indexesBehindEncryption), the encryption service opens
 * the file (a storage container, which this process cannot read) and its name, the transformer extracts the text, and
 * the chunks come back encrypted for the Vespa gateway to open. Otherwise the file is read and extracted here.
 * `profile: 'text'` chunks the file as plain text (TextStrategy) instead of running the file processor.
 */
export type StoredFile = { docId: string; fileName: string; mimeType: string; workspaceId: string; bucket?: string; profile?: 'text' };
type ExtractedFile = { result: ProcessingResult; size: number };

async function extractStoredFile(key: string, label: string, file: StoredFile): Promise<ExtractedFile> {
  const storageService = getStorageService(file.bucket);
  await assertIndexableSize(storageService, key, label);
  if (indexesBehindEncryption()) {
    return extractBehindEncryption(storageService, key, file);
  }
  return extractHere(storageService, key, file);
}

/** The bytes as stored: a container stays encrypted for the encryption service to open. */
async function readStoredBytes(storageService: ReturnType<typeof getStorageService>, key: string): Promise<Buffer> {
  if (storageService instanceof SafeStorageService) {
    return storageService.getStoredBuffer(key);
  }
  return storageService.getFileBuffer(key);
}

async function extractBehindEncryption(
  storageService: ReturnType<typeof getStorageService>,
  key: string,
  file: StoredFile,
): Promise<ExtractedFile> {
  const bytes = await readStoredBytes(storageService, key);
  const request: ExtractFileInput = {
    workspaceId: file.workspaceId,
    bytes,
    fileName: file.fileName,
    mimeType: file.mimeType,
  };
  if (file.profile) {
    request.profile = file.profile;
  }
  const { size, ...result } = await extractWithRetry(request);
  return { result: result as ProcessingResult, size };
}

/** A 4xx is the file's fault and is not tried again; no answer or a 5xx is, EXTRACT_RETRIES times. */
async function extractWithRetry(request: ExtractFileInput): Promise<ExtractFileResult> {
  for (let retries = 0; ; retries++) {
    try {
      return await getEncryptionProvider().extractFile(request);
    } catch (error) {
      const unavailable = error instanceof ProviderRequestError && (error.status === undefined || error.status >= 500);
      if (!unavailable || retries === EXTRACT_RETRIES) throw error;
      logger.warn('[FileContent] Extraction unavailable, trying again', { status: error.status });
      await new Promise((resolve) => setTimeout(resolve, EXTRACT_RETRY_DELAY_MS));
    }
  }
}

/** Without encryption only: the file processor is loaded here, so the orchestrator never loads it (it reads the database). */
async function extractHere(storageService: ReturnType<typeof getStorageService>, key: string, file: StoredFile): Promise<ExtractedFile> {
  const buffer = await storageService.getFileBuffer(key);
  let result: ProcessingResult;
  if (file.profile === 'text') {
    result = await new TextStrategy().parse(buffer, file.docId);
  } else {
    const { FileProcessor } = await import('@/services/fileProcessor');
    result = await FileProcessor.processBufferWithFallback(buffer, file.docId, file.fileName, file.mimeType);
  }
  return { result, size: buffer.length };
}

/**
 * `label: value` chunks (an RCA's), where a value may be the encryption service's ciphertext: behind encryption each
 * line is built next to its plaintext (vespaLabeledText) and comes back encrypted, so the indexer never reads it;
 * otherwise here.
 */
export type LabeledLine = { label: string; value: string | UnreadableString };

function labeledLine({ label, value }: LabeledLine): string {
  return `${label}: ${textForIndex(value)}`;
}

async function labeledChunks(lines: LabeledLine[], workspaceId: string | undefined): Promise<string[]> {
  if (!indexesBehindEncryption()) {
    return lines.map(labeledLine);
  }
  if (!workspaceId) {
    throw new Error('labeledChunks: no workspace to build the chunks under');
  }
  const requests = lines.map(({ label, value }) => ({
    template: vespaLabeledTextTemplate,
    inputs: { label, value: typeof value === 'string' ? UnreadableString.make(value) : value },
  }));
  const built = await composeIndexValues(requests, { workspaceId });
  return built.map(value => textForIndex(value));
}

/** Lines built behind encryption when `encrypted`, else here, kept in order. */
async function labeledLinesChunks(lines: (LabeledLine & { encrypted: boolean })[], workspaceId: string | undefined): Promise<string[]> {
  const encryptedLines = lines.filter(line => line.encrypted);
  const builtLines = await labeledChunks(encryptedLines, workspaceId);

  const chunks: string[] = [];
  let nextBuilt = 0;
  for (const line of lines) {
    if (line.encrypted) {
      chunks.push(builtLines[nextBuilt]);
      nextBuilt++;
    } else {
      chunks.push(labeledLine(line));
    }
  }
  return chunks;
}

/**
 * A keyed canvas's chunks, behind encryption: the encryption service opens the content with the canvas key, has the
 * transformer chunk it, and returns the chunks sealed to the Vespa gateway (hashed and embedded there) and under the
 * canvas key (its chunks_enc). Neither the indexer nor the gateway needs the canvas key.
 */
async function keyedCanvasChunks(canvasId: string, content: CanvasBlob, workspaceId: string | undefined): Promise<CanvasIndexChunksResult> {
  const version = config.vespa.gatewayTransitKeyVersion;
  if (!version) {
    throw new Error('VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set, so a keyed canvas cannot be indexed');
  }
  if (!workspaceId) {
    throw new Error(`canvas ${canvasId}: no workspace to open its content under`);
  }
  const input = { workspaceId, canvasId, content, proxyClient: { role: 'vespa-gateway' as const, version } };
  return getEncryptionProvider().canvasIndexChunks(input);
}

/**
 * Where a file document's content comes from:
 * - 'stored-file': a file in storage (attachment, knowledge-base item, transcript), extracted. `path` as the row holds
 *   it; `sizeFromFile` sets fileSize to the stored size; `chunksOnly` keeps just the text chunks (a transcript).
 *   A failed extraction leaves the document without content, still searchable by its metadata.
 * - 'keyed-canvas': a canvas sealed under its canvas key, chunked behind encryption.
 * - 'labeled-lines': `label: value` lines (an RCA), the encrypted ones built behind encryption.
 */
export type FileContentSource =
  | { kind: 'stored-file'; path: string; label: string; file: StoredFile; sizeFromFile: boolean; chunksOnly?: boolean }
  | { kind: 'keyed-canvas'; canvasId: string; blob: CanvasBlob; workspaceId?: string }
  | { kind: 'labeled-lines'; lines: (LabeledLine & { encrypted: boolean })[]; workspaceId?: string };

/** A file document mapped from the database, and its content still to fetch (none when it has no content, or has it). */
export type FileParts = { doc: VespaFileDocument; content?: FileContentSource };

function positions(chunks: string[]): string[] {
  return chunks.map((_, index) => String(index));
}

async function withStoredFile(doc: VespaFileDocument, source: Extract<FileContentSource, { kind: 'stored-file' }>): Promise<VespaFileDocument> {
  try {
    const key = toStorageKey(source.path, source.label);
    const { result, size } = await extractStoredFile(key, source.label, source.file);
    logger.info(`[FileContent] Extracted ${result.chunks.length} chunks from ${source.label} using ${result.processingMethod}`);
    const filled: VespaFileDocument = { ...doc, chunks: result.chunks, chunks_pos: positions(result.chunks) };
    if (source.sizeFromFile) {
      filled.fileSize = size;
    }
    if (source.chunksOnly) {
      return filled;
    }
    if (result.chunks_pos) {
      filled.chunks_pos = result.chunks_pos.map(String);
    }
    filled.chunks_map = result.chunks_map;
    filled.image_chunks = result.image_chunks ?? [];
    filled.image_chunks_pos = (result.image_chunks_pos ?? []).map(String);
    filled.documentOutline = result.documentOutline;
    return filled;
  } catch (error) {
    logger.error(`[FileContent] Failed to extract ${source.label}; indexing its metadata only:`, error);
    return doc;
  }
}

/** Behind encryption a keyed canvas goes as its chunks, sealed by the encryption service; otherwise as its blob. */
async function withKeyedCanvas(doc: VespaFileDocument, source: Extract<FileContentSource, { kind: 'keyed-canvas' }>): Promise<VespaFileDocument> {
  if (!indexesBehindEncryption()) {
    return { ...doc, canvasContent: source.blob };
  }
  const sealed = await keyedCanvasChunks(source.canvasId, source.blob, source.workspaceId);
  return { ...doc, chunks: sealed.chunks, chunks_pos: positions(sealed.chunks), canvasChunksSealed: sealed.sealedChunks };
}

async function withLabeledLines(doc: VespaFileDocument, source: Extract<FileContentSource, { kind: 'labeled-lines' }>): Promise<VespaFileDocument> {
  const chunks = await labeledLinesChunks(source.lines, source.workspaceId);
  return { ...doc, chunks, chunks_pos: positions(chunks) };
}

/** The file document with its content filled in. */
export async function applyFileContent({ doc, content }: FileParts): Promise<VespaFileDocument> {
  if (!content) {
    return doc;
  }
  if (content.kind === 'stored-file') {
    return withStoredFile(doc, content);
  }
  if (content.kind === 'keyed-canvas') {
    return withKeyedCanvas(doc, content);
  }
  return withLabeledLines(doc, content);
}
