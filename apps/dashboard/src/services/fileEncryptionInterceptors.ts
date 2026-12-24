import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import {
  FILE_ENCRYPTION_HEADER,
  FILE_ENCRYPTION_HEADER_VALUE,
  decryptDownloadedFile,
  encryptFileForUpload,
  hasFileContainerMagic,
  clientEncryptsField,
  findRequestRule,
  getClientManifest,
  isValidFileChunkSize,
} from '@xyne/shared';
import { getEncryptionState, isEncryptionReady } from '../machines/encryptionMachine';

/**
 * Uploads: the files of a multipart upload are encrypted by the route's manifest rule, with the
 * text fields (encryptionInterceptors.ts, with uploadFileContainer below). Downloads: a file
 * download (blob or arraybuffer response) on a route whose manifest rule encrypts its `file` is
 * asked for as a container (a route with no rule is plaintext). JSON and other requests are left alone.
 */
function pathOf(config: InternalAxiosRequestConfig): string {
  return new URL(config.url ?? '', 'http://localhost').pathname;
}

/** Whether files on the client-encrypted routes are encrypted and decrypted here. */
export function fileEncryptionActive(): boolean {
  if (!isEncryptionReady()) return false;
  const { keyring, apiClientEncryptionEnabled, fileChunkSize } = getEncryptionState();
  return keyring !== null && apiClientEncryptionEnabled && isValidFileChunkSize(fileChunkSize);
}

/** `file` as its transit container (same name and type), for a field its rule encrypts. */
export async function uploadFileContainer(file: File): Promise<File> {
  // A request re-sent after a stale-manifest retry already carries containers.
  if (hasFileContainerMagic(new Uint8Array(await file.slice(0, 4).arrayBuffer()))) return file;
  const { keyring, fileChunkSize } = getEncryptionState();
  const container = await encryptFileForUpload(file, keyring!, fileChunkSize);
  return new File([container], file.name, { type: file.type });
}

/** Whether the manifest has a rule for `GET path` that does not list `file` as plaintext. */
function downloadRuleEncryptsFile(path: string): boolean {
  const manifest = getClientManifest();
  const rule = manifest ? findRequestRule(manifest, 'GET', path) : undefined;
  return rule !== undefined && clientEncryptsField(rule, 'file') === true;
}

export function fileEncryptionRequestInterceptor(
  config: InternalAxiosRequestConfig,
): InternalAxiosRequestConfig {
  if (!fileEncryptionActive()) return config;
  const method = config.method?.toLowerCase();
  const path = pathOf(config);

  if (
    method === 'get' &&
    (config.responseType === 'blob' || config.responseType === 'arraybuffer') &&
    downloadRuleEncryptsFile(path)
  ) {
    config.headers.set(FILE_ENCRYPTION_HEADER, FILE_ENCRYPTION_HEADER_VALUE);
  }
  return config;
}

/**
 * Decrypt a download the request interceptor asked for as a transit container. Files stored
 * before encryption come back as plaintext and are left as they are.
 */
export async function fileEncryptionResponseInterceptor(
  response: AxiosResponse<unknown>,
): Promise<AxiosResponse<unknown>> {
  if (response.config.headers?.get?.(FILE_ENCRYPTION_HEADER) !== FILE_ENCRYPTION_HEADER_VALUE)
    return response;
  if (response.config.method?.toLowerCase() !== 'get') return response;
  const { keyring } = getEncryptionState();
  if (!keyring) return response;

  const data = response.data;
  const blob = data instanceof Blob ? data : data instanceof ArrayBuffer ? new Blob([data]) : null;
  if (!blob) return response;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!hasFileContainerMagic(bytes)) return response;

  const plaintext = await decryptDownloadedFile(bytes, keyring);
  const contentType = String(
    response.headers['content-type'] ?? (data instanceof Blob ? data.type : ''),
  );
  response.data =
    response.config.responseType === 'arraybuffer'
      ? plaintext.buffer
      : new Blob([plaintext], { type: contentType });
  return response;
}

/** Whether a service worker can stream encrypted attachments for this page (public/sw.js). */
export function fileStreamWorkerReady(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller);
}

/**
 * Answers the service worker that streams encrypted attachments (public/sw.js): whether file
 * encryption is on, and the transit key for a key id. The key goes over as the keyring's
 * non-extractable CryptoKey, so it never leaves the browser and cannot be read as bytes.
 */
export function answerFileStreamWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    const port = event.ports[0];
    const data = event.data as { type?: unknown; keyId?: unknown } | null;
    if (!port || !data) return;
    if (data.type === 'file-encryption-state') {
      port.postMessage({ active: fileEncryptionActive() });
      return;
    }
    if (data.type === 'file-encryption-key' && typeof data.keyId === 'string') {
      const { keyring } = getEncryptionState();
      if (!fileEncryptionActive() || !keyring) {
        port.postMessage({ key: null });
        return;
      }
      keyring.forKeyId(data.keyId).then(
        key => port.postMessage({ key }),
        () => port.postMessage({ key: null }),
      );
    }
  });
}
