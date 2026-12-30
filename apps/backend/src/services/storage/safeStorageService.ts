import { createCache } from '@xyne/cache';
import type {
  DeleteResult,
  FileMetadata,
  ListedFile,
  ObjectEncryption,
  ObjectInfo,
  ObjectKeyOptions,
  ObjectRead,
  ReadBufferOptions,
  ReadStreamOptions,
  StorageService,
  UploadOptions,
  UploadResult,
  UploadToPathOptions,
  UploadV2Options,
} from '@xyne/storage';
import { assertBufferable } from '@xyne/storage';
import { createWriteStream } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { config } from '@/config/env';
import { currentWorkspaceId } from '@/database/tenant/context';
import { clientFileCaller, isUnencryptedFileWrite } from '@/middleware/clientFileEncryption';
import { getEncryptionProvider, type TransitCaller } from '@/services/encryption';
import { sealedFileChunks } from '@/services/encryption/unreadableBuilder';
import type { UnreadableString } from '@xyne/spec';
import {
  collect,
  MAX_HEADER_LENGTH,
  reencryptFileForClient,
  reencryptFileRangeForClient,
  sealFile,
} from './fileContainerStream';
import { FILE_CHUNK_OVERHEAD, filePlaintextLength, parseFileHeader, type FileContainerHeader } from '@xyne/shared';

/** Custom-metadata keys that say how an object is encrypted. */
const META_VERSION = 'enc-v';
const META_WRAPPED_KEY = 'enc-wdek';
/** Written before this file existed: a per-object GCS CSEK, wrapped in `enc-wdek`. Read only. */
const CSEK_VERSION = '1';
/** A workspace storage container (@xyne/shared file-container), encrypted by the encryption service. */
const CONTAINER_VERSION = '2';

const KEY_CACHE_MAX_ENTRIES = 1024;
const KEY_CACHE_TTL_MS = 5 * 60 * 1000;

type SafeStorageOptions = {
  /** Plaintext bytes per chunk of a newly encrypted file. */
  chunkSize: number;
};

/** Where an encrypted object's plaintext lies, for range reads. */
export type EncryptedLayout = {
  header: FileContainerHeader;
  /** Bytes in storage: the container. */
  storedSize: number;
  plaintextSize: number;
  totalChunks: number;
};

/**
 * A file the backend holds only sealed: a transit container for `caller` (a Gmail attachment, sealed
 * by the egress gateway for the backend's lane), or one sealed workspace value with its bytes (an
 * inline image of a desk email).
 */
export type SealedFileSource =
  /** `container` as a function: the file is fetched only when it is stored, and stored as it arrives. */
  | { kind: 'transit'; container: Buffer | (() => Promise<Readable>); caller: TransitCaller }
  | { kind: 'value'; value: UnreadableString };

type StoredAs =
  | { kind: 'plaintext' }
  | { kind: 'csek'; key: ObjectKeyOptions }
  | { kind: 'container' };

/**
 * Encrypts every new object as a workspace storage container: the encryption service
 * encrypts it chunk by chunk under the workspace storage key, from plaintext (files the
 * backend writes) or from the client's transit container (routes mounted with
 * clientFileEncryption), so a client's file is never plaintext here. GCS stores the bytes as
 * they are.
 *
 * Reads tell objects apart by their metadata: plaintext, a GCS CSEK object from before
 * (`enc-v: 1`, the key unwrapped by the encryption service and handed to GCS), or a
 * container (`enc-v: 2`). A clientFileEncryption request gets a container re-encrypted for its
 * transit key. Any other reader is refused: a container never leaves here as plaintext.
 */
export class SafeStorageService implements StorageService {
  /** By `<workspaceId> <wrappedKey>`: a key opened for one workspace is never reused for another. */
  private readonly keys = createCache<string, Buffer>({
    max: KEY_CACHE_MAX_ENTRIES,
    ttlMs: KEY_CACHE_TTL_MS,
    fetch: async (cacheKey) => {
      const [workspaceId, wrappedKey] = cacheKey.split(' ');
      const [key] = await getEncryptionProvider().unwrapStorageKeys([wrappedKey], workspaceId);
      return key;
    },
  });

  constructor(
    private readonly inner: StorageService,
    private readonly options: SafeStorageOptions,
  ) {}

  async uploadFile(buffer: Buffer, options: UploadOptions): Promise<UploadResult> {
    if (!this.encrypts()) return this.inner.uploadFile(buffer, options);
    const { bytes, plaintextBytes } = await this.sealBuffer(buffer);
    const result = await this.inner.uploadFile(bytes, { ...options, encryption: CONTAINER_ENCRYPTION });
    return { ...result, size: plaintextBytes };
  }

  async uploadStream(stream: NodeJS.ReadableStream, options: UploadOptions): Promise<UploadResult> {
    if (!this.encrypts()) return this.inner.uploadStream(stream, options);
    const sealed = this.sealStream(stream);
    const result = await this.inner.uploadStream(sealed.stream, { ...options, encryption: CONTAINER_ENCRYPTION });
    return { ...result, size: await sealed.plaintextBytes };
  }

  async uploadFileV2(buffer: Buffer, options: UploadV2Options): Promise<UploadResult> {
    if (!this.encrypts()) return this.inner.uploadFileV2(buffer, options);
    const { bytes, plaintextBytes } = await this.sealBuffer(buffer);
    const result = await this.inner.uploadFileV2(bytes, { ...options, encryption: CONTAINER_ENCRYPTION });
    return { ...result, size: plaintextBytes };
  }

  async uploadStreamToPath(stream: NodeJS.ReadableStream, options: UploadToPathOptions): Promise<UploadResult> {
    if (!this.encrypts()) return this.inner.uploadStreamToPath(stream, options);
    const sealed = this.sealStream(stream);
    const result = await this.inner.uploadStreamToPath(sealed.stream, { ...options, encryption: CONTAINER_ENCRYPTION });
    return { ...result, size: await sealed.plaintextBytes };
  }

  /**
   * A sealed file (SealedFileSource) stored as `workspaceId`'s storage container: the encryption service
   * opens it and seals it under the storage key.
   */
  async uploadSealed(source: SealedFileSource, workspaceId: string, options: UploadOptions): Promise<UploadResult> {
    if (source.kind === 'transit' && typeof source.container === 'function') {
      const sealed = sealFile((await source.container()) as AsyncIterable<Buffer>, { workspaceId, caller: source.caller, chunkSize: this.options.chunkSize });
      const stored = await this.inner.uploadStream(sealed.stream, { ...options, encryption: CONTAINER_ENCRYPTION });
      return { ...stored, size: await sealed.plaintextBytes };
    }
    let bytes: Buffer;
    let plaintextBytes: number;
    if (source.kind === 'transit') {
      const sealed = sealFile(Readable.from([source.container as Buffer]), { workspaceId, caller: source.caller, chunkSize: this.options.chunkSize });
      bytes = await collect(sealed.stream);
      plaintextBytes = await sealed.plaintextBytes;
    } else {
      const sealed = await sealedFileChunks(source.value, workspaceId, this.options.chunkSize);
      bytes = Buffer.concat([Buffer.from(sealed.header, 'base64'), ...sealed.chunks]);
      plaintextBytes = sealed.chunks.reduce((total, chunk) => total + chunk.length - FILE_CHUNK_OVERHEAD, 0);
    }
    const result = await this.inner.uploadFile(bytes, { ...options, encryption: CONTAINER_ENCRYPTION });
    return { ...result, size: plaintextBytes };
  }

  /**
   * The object's bytes for the encryption service to open (`extractFile`): a container as stored,
   * which only that service can read; anything else as `getFileBuffer` reads it.
   */
  async getStoredBuffer(path: string, options?: Pick<ReadBufferOptions, 'maxBytes'>): Promise<Buffer> {
    const stored = await this.storedAs(path);
    const maxBytes = options?.maxBytes;
    if (stored.kind === 'container') return this.inner.getFileBuffer(path, undefined, { maxBytes });
    return this.inner.getFileBuffer(path, undefined, { ...csekKey(stored), maxBytes });
  }

  async getFileBuffer(path: string, maxRetries?: number, options?: Pick<ReadBufferOptions, 'maxBytes'>): Promise<Buffer> {
    const stored = await this.storedAs(path);
    const maxBytes = options?.maxBytes;
    if (stored.kind === 'container') {
      // The stored size (a little over the file's own): refused before the container is opened.
      assertBufferable(path, (await this.inner.headObject(path))?.size, { maxBytes });
      return collect(await this.openContainer(path));
    }
    return this.inner.getFileBuffer(path, maxRetries, { ...csekKey(stored), maxBytes });
  }

  async downloadFile(remotePath: string, localPath: string): Promise<void> {
    const stored = await this.storedAs(remotePath);
    if (stored.kind === 'container') {
      await pipeline(await this.openContainer(remotePath), createWriteStream(localPath));
      return;
    }
    return this.inner.downloadFile(remotePath, localPath, csekKey(stored));
  }

  async createReadStream(path: string, options?: ReadStreamOptions): Promise<NodeJS.ReadableStream> {
    const stored = await this.storedAs(path);
    if (stored.kind === 'container') {
      if (options?.start !== undefined || options?.end !== undefined) {
        throw new Error(`Range reads are not available for encrypted files: ${path}`);
      }
      return this.openContainer(path);
    }
    return this.inner.createReadStream(path, { ...options, ...csekKey(stored) });
  }

  async getObject(path: string): Promise<ObjectRead | null> {
    const stored = await this.storedAs(path);
    if (stored.kind !== 'container') return this.inner.getObject(path, csekKey(stored));
    const caller = readerCaller(path);
    const read = await this.inner.getObject(path);
    if (!read) return null;
    // The size GCS reports is the stored container's, not the file's.
    const info = { ...read.info, size: undefined };
    return { info, stream: openForCaller(read.stream as AsyncIterable<Buffer>, caller) };
  }

  async moveFile(sourcePath: string, destinationPath: string): Promise<void> {
    return this.inner.moveFile(sourcePath, destinationPath, csekKey(await this.storedAs(sourcePath)));
  }

  async generateSignedUrl(filename: string, expirationHours?: number): Promise<string> {
    if ((await this.storedAs(filename)).kind !== 'plaintext') {
      throw new Error(`Signed URLs are not available for encrypted objects: ${filename}`);
    }
    return this.inner.generateSignedUrl(filename, expirationHours);
  }

  deleteFile(filename: string): Promise<DeleteResult> {
    return this.inner.deleteFile(filename);
  }

  fileExists(filename: string): Promise<boolean> {
    return this.inner.fileExists(filename);
  }

  getFileMetadata(filename: string): Promise<FileMetadata> {
    return this.inner.getFileMetadata(filename);
  }

  headObject(path: string): Promise<ObjectInfo | null> {
    return this.inner.headObject(path);
  }

  listFiles(prefix: string): Promise<ListedFile[]> {
    return this.inner.listFiles(prefix);
  }

  listPrefixes(prefix: string): Promise<string[]> {
    return this.inner.listPrefixes(prefix);
  }

  ensureBucketExists(): Promise<void> {
    return this.inner.ensureBucketExists();
  }

  checkBucketExists(): Promise<void> {
    return this.inner.checkBucketExists();
  }

  buildStorageUri(path: string): string {
    return this.inner.buildStorageUri(path);
  }

  /** Whether a write now is encrypted: on, unless the request's route stores files unencrypted. */
  private encrypts(): boolean {
    return !isUnencryptedFileWrite();
  }

  private sealStream(source: NodeJS.ReadableStream): ReturnType<typeof sealFile> {
    return sealFile(source as AsyncIterable<Buffer>, {
      workspaceId: requireWorkspaceId(),
      caller: clientFileCaller(),
      chunkSize: this.options.chunkSize,
    });
  }

  private async sealBuffer(buffer: Buffer): Promise<{ bytes: Buffer; plaintextBytes: number }> {
    const sealed = this.sealStream(Readable.from([buffer]));
    const bytes = await collect(sealed.stream);
    return { bytes, plaintextBytes: await sealed.plaintextBytes };
  }

  private async openContainer(path: string): Promise<Readable> {
    const caller = readerCaller(path);
    return openForCaller((await this.inner.createReadStream(path)) as AsyncIterable<Buffer>, caller);
  }

  /**
   * An encrypted file for the egress gateway, which alone opens it: `size` is the file's own, and
   * `open` streams it encrypted for the gateway. `null` for any other object.
   */
  async forEgressGateway(path: string): Promise<{ size: number; open: () => Promise<Readable> } | null> {
    const layout = await this.encryptedLayout(path);
    if (!layout) return null;
    const workspaceId = requireWorkspaceId();
    const caller: TransitCaller = { proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } };
    return {
      size: layout.plaintextSize,
      open: async () => reencryptFileForClient((await this.inner.createReadStream(path)) as AsyncIterable<Buffer>, { workspaceId, caller }),
    };
  }

  /**
   * The layout of an encrypted (`enc-v: 2`) object, read from its header; null for any other
   * object. For range reads, which address the file's plaintext.
   */
  async encryptedLayout(path: string): Promise<EncryptedLayout | null> {
    if ((await this.storedAs(path)).kind !== 'container') return null;
    const storedSize = Number((await this.inner.headObject(path))?.size ?? 0);
    const head = await collect(await this.inner.createReadStream(path, { start: 0, end: MAX_HEADER_LENGTH - 1 }));
    const header = parseFileHeader(head);
    if (!header) throw new Error(`Encrypted file header is truncated: ${path}`);
    const plaintextSize = filePlaintextLength(header.bytes.length, header.chunkSize, storedSize);
    if (plaintextSize === null) throw new Error(`Encrypted file has an invalid length: ${path}`);
    return {
      header,
      storedSize,
      plaintextSize,
      totalChunks: Math.max(1, Math.ceil(plaintextSize / header.chunkSize)),
    };
  }

  /**
   * Chunks `first`..`last` of an encrypted object, re-encrypted for the request's client: a
   * transit container header followed by those chunks. Only they are read from storage.
   */
  async openContainerChunks(path: string, layout: EncryptedLayout, first: number, last: number): Promise<Readable> {
    const caller = readerCaller(path);
    const headerLength = layout.header.bytes.length;
    const record = layout.header.chunkSize + FILE_CHUNK_OVERHEAD;
    const start = headerLength + first * record;
    const end = Math.min(headerLength + (last + 1) * record, layout.storedSize) - 1;
    const stored = await this.inner.createReadStream(path, { start, end });
    return reencryptFileRangeForClient(stored as AsyncIterable<Buffer>, {
      workspaceId: requireWorkspaceId(),
      caller,
      header: layout.header,
      firstIndex: first,
      totalChunks: layout.totalChunks,
    });
  }

  /** How the object at `path` is stored; a missing object reads as plaintext (the read then reports it). */
  private async storedAs(path: string): Promise<StoredAs> {
    const metadata = (await this.inner.headObject(path))?.metadata;
    const version = metadata?.[META_VERSION];
    if (version === CONTAINER_VERSION) return { kind: 'container' };
    const wrappedKey = metadata?.[META_WRAPPED_KEY];
    if (version !== CSEK_VERSION || !wrappedKey) return { kind: 'plaintext' };
    const encryptionKey = await this.keys.get(`${requireWorkspaceId()} ${wrappedKey}`);
    if (!encryptionKey) {
      throw new Error(`Encryption key for ${path} could not be unwrapped`);
    }
    return { kind: 'csek', key: { encryptionKey } };
  }
}

/** Container bytes are already encrypted: no CSEK, only the metadata that says what they are. */
const CONTAINER_ENCRYPTION: ObjectEncryption = { customMetadata: { [META_VERSION]: CONTAINER_VERSION } };

function csekKey(stored: StoredAs): ObjectKeyOptions | undefined {
  return stored.kind === 'csek' ? stored.key : undefined;
}

/** Only a clientFileEncryption request reads a container: it gets the file under its transit key. */
function readerCaller(path: string): TransitCaller {
  const caller = clientFileCaller();
  if (!caller) throw new Error(`Encrypted file can only be read by a client that decrypts it: ${path}`);
  return caller;
}

/** A whole container, re-encrypted for the request's client. */
function openForCaller(source: AsyncIterable<Buffer>, caller: TransitCaller): Readable {
  return reencryptFileForClient(source, { workspaceId: requireWorkspaceId(), caller });
}

/** Files are under their workspace's storage key, so a read or write without a workspace fails. */
function requireWorkspaceId(): string {
  const workspaceId = currentWorkspaceId();
  if (!workspaceId) throw new Error('No workspace in tenant context; a file is read and written only under its workspace');
  return workspaceId;
}
