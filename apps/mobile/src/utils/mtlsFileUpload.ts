/**
 * mTLS File Upload Utility for React Native
 *
 * Provides multipart/form-data file uploads over mTLS connections.
 * Uses mtlsFetch for direct mTLS communication without proxy.
 */

import * as FileSystem from 'expo-file-system/legacy';
import {
  encodeFileHeader,
  FILE_ENCRYPTION_HEADER,
  FILE_ENCRYPTION_HEADER_VALUE,
  isClientEncryptedFileRoute,
  isValidFileChunkSize,
  toBase64,
} from '@xyne/shared';
import { v4 as uuidv4 } from 'uuid';

import { LotusTransitKey } from '@/src/modules/transit-key/NativeTransitKeyModule';
import { getActiveFileChunkSize, getActiveKeyring } from '@/src/services/encryption/activeKeyring';
import { fileUriToNativePath, getResponseText, mtlsFetch } from './mtlsHttpClient';

/** Bytes in an encrypted file's id. `encodeFileHeader` throws on any other length. */
const FILE_ID_LENGTH = 16;

export interface MultipartFile {
  uri: string;
  name: string;
  type: string;
}

export interface ThumbnailFile {
  uri: string;
  name: string;
  type: string;
}

export interface MtlsMultipartUploadOptions {
  url: string;
  fields?: Record<string, string | string[]>;
  files: MultipartFile[];
  thumbnails?: ThumbnailFile[];
  headers?: Record<string, string>;
  allowRepeatedFields?: boolean;
  /** Passed to `mtlsFetch`; the native multipart path (no `allowRepeatedFields`) has no JS deadline. */
  timeoutMs?: number;
}

export interface MtlsUploadResponse {
  statusCode: number;
  body: string;
  headers: Record<string, string>;
}

type NativeFormDataPart = {
  uri?: string;
  name?: string;
  fieldName: string;
  headers: Record<string, string>;
};

/**
 * Build a FormData object from fields, files, and optional thumbnails.
 * React Native FormData requires { uri, type, name } objects for files.
 */
function buildFormData(
  fields: Record<string, string | string[]>,
  files: MultipartFile[],
  thumbnails?: ThumbnailFile[],
): FormData {
  const formData = new FormData();

  // Add fields — arrays are appended as repeated keys so multer parses them as string[].
  Object.entries(fields).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      value.forEach(v => formData.append(key, v));
    } else {
      formData.append(key, value);
    }
  });

  // Add files
  for (const file of files) {
    formData.append('files', {
      uri: file.uri,
      type: file.type,
      name: file.name,
    } as unknown as Blob);
  }

  // Add thumbnails if provided (for video/document previews)
  if (thumbnails) {
    for (const thumb of thumbnails) {
      if (thumb.uri) {
        formData.append('thumbnails', {
          uri: thumb.uri,
          type: thumb.type,
          name: thumb.name,
        } as unknown as Blob);
      } else {
        // Empty thumbnail placeholder for files without thumbnails
        formData.append('thumbnails', '');
      }
    }
  }

  // Without certificates iOS sends React Native's own parts, whose percent-encoded names the
  // server would keep ("a%20b.pdf"). Characters that would break the header, or slashes, where the
  // server would cut the name, become "_".
  const native = formData as FormData & { getParts: () => NativeFormDataPart[] };
  const getParts = native.getParts.bind(native);
  native.getParts = (): NativeFormDataPart[] => {
    const parts = getParts();
    for (const part of parts) {
      if (!part.uri || !part.name) continue;
      // eslint-disable-next-line no-control-regex
      const name = part.name.replace(/[\x00-\x1f\x7f"\\/]/g, '_');
      part.headers['content-disposition'] =
        `form-data; name="${part.fieldName}"; filename="${name}"`;
    }
    return parts;
  };

  return formData;
}

type FileEncryptor = <File extends { uri: string }>(file: File) => Promise<File>;

/**
 * Encrypts an upload's files into `directory` as transit containers, as the dashboard does. Null
 * when they go as they are: encryption is off, the server reads this route's files itself, or
 * the binary was built before `encryptFile`.
 */
function fileEncryptorFor(url: string, directory: string): FileEncryptor | null {
  const keyring = getActiveKeyring();
  const chunkSize = getActiveFileChunkSize();
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (
    !keyring ||
    !isValidFileChunkSize(chunkSize) ||
    !isClientEncryptedFileRoute('POST', path) ||
    !LotusTransitKey?.encryptFile
  ) {
    return null;
  }
  const encryptFile = LotusTransitKey.encryptFile.bind(LotusTransitKey);
  return async file => {
    // An empty thumbnail placeholder.
    if (!file.uri) return file;
    const { key, keyId } = await keyring.current();
    const fileId = crypto.getRandomValues(new Uint8Array(FILE_ID_LENGTH));
    const uri = `${directory}${uuidv4()}`;
    // Native: AES in JS would block the app for seconds on a photo.
    await encryptFile(
      fileUriToNativePath(file.uri),
      fileUriToNativePath(uri),
      toBase64(key as Uint8Array),
      toBase64(encodeFileHeader(keyId, chunkSize, fileId).bytes),
      chunkSize,
    );
    return { ...file, uri };
  };
}

/** One at a time, so a group of videos does not fill the native threads. */
async function encryptAll<File extends { uri: string }>(
  files: File[],
  encrypt: FileEncryptor,
): Promise<File[]> {
  const encrypted: File[] = [];
  for (const file of files) encrypted.push(await encrypt(file));
  return encrypted;
}

/**
 * Perform a multipart/form-data upload over mTLS, with the files encrypted when encryption is on.
 *
 * Uses mtlsFetch for direct mTLS communication, eliminating the need for a proxy.
 */
export async function mtlsMultipartUpload(
  options: MtlsMultipartUploadOptions,
): Promise<MtlsUploadResponse> {
  const directory = `${FileSystem.cacheDirectory}encrypted-uploads/${uuidv4()}/`;
  const encrypt = fileEncryptorFor(options.url, directory);
  if (!encrypt) return sendMultipartUpload(options);
  try {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    return await sendMultipartUpload({
      ...options,
      files: await encryptAll(options.files, encrypt),
      ...(options.thumbnails && { thumbnails: await encryptAll(options.thumbnails, encrypt) }),
      headers: { ...options.headers, [FILE_ENCRYPTION_HEADER]: FILE_ENCRYPTION_HEADER_VALUE },
    });
  } finally {
    await FileSystem.deleteAsync(directory, { idempotent: true }).catch(() => undefined);
  }
}

async function sendMultipartUpload(
  options: MtlsMultipartUploadOptions,
): Promise<MtlsUploadResponse> {
  const {
    url,
    fields = {},
    files,
    thumbnails,
    headers = {},
    allowRepeatedFields,
    timeoutMs,
  } = options;

  // Build FormData for upload
  const formData = buildFormData(fields, files, thumbnails);

  // eslint-disable-next-line no-console
  console.log('[mtlsMultipartUpload] Uploading via mtlsFetch:', url, {
    fieldKeys: Object.keys(fields),
    hasChannelId: typeof fields['channelId'] === 'string' && fields['channelId'].length > 0,
    hasDraftMessageId:
      typeof fields['draftMessageId'] === 'string' && fields['draftMessageId'].length > 0,
    fileCount: files.length,
    thumbnailCount: thumbnails?.length ?? 0,
  });

  // Use mtlsFetch for direct mTLS communication (handles both local and protected hosts)
  const response = await mtlsFetch(url, {
    method: 'POST',
    body: formData,
    headers,
    ...(allowRepeatedFields !== undefined && { allowRepeatedFields }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });

  // Decode base64 response body if needed. Non-base64 JSON responses may already come back
  // as a parsed object — getResponseText restrings it so callers can keep treating `body` as
  // a JSON string.
  return {
    statusCode: response.statusCode,
    body: getResponseText(response),
    headers: response.headers as Record<string, string>,
  };
}

/**
 * Check if multipart mTLS upload is available.
 * Returns true since mtlsFetch handles mTLS natively.
 */
export function isMtlsMultipartUploadAvailable(): boolean {
  return true;
}
