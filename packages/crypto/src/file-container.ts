import type { TransitKeyring } from './keyring.js';
import { unavailable } from './unavailable.js';

/** Leading bytes of an encrypted file container. */
export const FILE_CONTAINER_MAGIC = 'XEF1';
/** Request header that asks for encrypted file uploads/downloads. */
export const FILE_ENCRYPTION_HEADER = 'x-file-encryption';
export const FILE_ENCRYPTION_HEADER_VALUE = FILE_CONTAINER_MAGIC;

/** Every route moves files as plaintext in this build. */
export const PLAINTEXT_FILE_ROUTES: ReadonlyArray<{ method: string; path: string }> = [];

export function isPlaintextFileRoute(_method: string, _pathname: string): boolean {
  return true;
}

export function isClientEncryptedFileRoute(_method: string, _pathname: string): boolean {
  return false;
}

export const FILE_ID_LENGTH = 16;
export const FILE_CHUNK_IV_LENGTH = 12;
export const FILE_CHUNK_TAG_LENGTH = 16;
/** Bytes a chunk adds to its plaintext. */
export const FILE_CHUNK_OVERHEAD = FILE_CHUNK_IV_LENGTH + FILE_CHUNK_TAG_LENGTH;
export const MIN_FILE_CHUNK_SIZE = 4 * 1024;
export const MAX_FILE_CHUNK_SIZE = 4 * 1024 * 1024;

export interface FileContainerHeader {
  keyId: string;
  chunkSize: number;
  fileId: Uint8Array;
  /** The header's encoded bytes. */
  bytes: Uint8Array;
}

export function isValidFileChunkSize(chunkSize: number): boolean {
  return Number.isSafeInteger(chunkSize) && chunkSize >= MIN_FILE_CHUNK_SIZE && chunkSize <= MAX_FILE_CHUNK_SIZE;
}

export function encodeFileHeader(_keyId: string, _chunkSize: number, _fileId: Uint8Array): FileContainerHeader {
  return unavailable('encodeFileHeader');
}

export function hasFileContainerMagic(bytes: Uint8Array): boolean {
  if (bytes.length < FILE_CONTAINER_MAGIC.length) return false;
  for (let i = 0; i < FILE_CONTAINER_MAGIC.length; i++) {
    if (bytes[i] !== FILE_CONTAINER_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

/** No container can be read in this build. */
export function parseFileHeader(_bytes: Uint8Array): FileContainerHeader | null {
  return null;
}

export function fileChunkAad(_header: Uint8Array, _index: number, _last: boolean): Uint8Array<ArrayBuffer> {
  return unavailable('fileChunkAad');
}

export function fileContainerLength(_headerLength: number, _chunkSize: number, _plaintextLength: number): number {
  return unavailable('fileContainerLength');
}

export function filePlaintextLength(_headerLength: number, _chunkSize: number, _containerLength: number): number | null {
  return null;
}

export async function encryptFileForUpload(_file: Blob, _keyring: TransitKeyring, _chunkSize: number): Promise<Blob> {
  return unavailable('encryptFileForUpload');
}

export async function decryptDownloadedFile(
  _container: Uint8Array,
  _keyring: TransitKeyring,
): Promise<Uint8Array<ArrayBuffer>> {
  return unavailable('decryptDownloadedFile');
}
