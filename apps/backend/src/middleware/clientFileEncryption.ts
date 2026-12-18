import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { FILE_ENCRYPTION_HEADER, FILE_ENCRYPTION_HEADER_VALUE } from '@xyne/shared';
import { config } from '@/config/env';
import { currentRequest } from '@/database/tenant/context';
import type { TransitCaller } from '@/services/encryption';
import { transitCaller } from './decryptionMiddleware';

const CLIENT_FILE_ENCRYPTION = Symbol('clientFileEncryption');
/** The ingress transit proxy's identity header (`TRANSIT_PROXY_HEADER` in apps/middelware/authenticator.ts). */
const TRANSIT_PROXY_HEADER = 'x-xyne-transit-proxy';
/** Bot file routes, whose files only the ingress transit proxy encrypts and decrypts. */
const BOT_FILE_ROUTE = /^\/api\/apps\/(?:files|ticket)\//;
/** 400 code for an encrypted upload while file encryption is off (the transit proxy retries plain). */
const FILE_ENCRYPTION_DISABLED_CODE = 'FILE_ENCRYPTION_DISABLED';

/**
 * Routes whose uploads are stored unencrypted: workspace-wide images the browser loads by
 * address (`<img src>`), where nothing could add the file encryption header or decrypt.
 * Their reads need nothing: an object without `enc-v` is read as plaintext.
 */
const UNENCRYPTED_FILE_WRITES: ReadonlyArray<{ method: string; path: RegExp }> = [
  // Custom emojis: shown by address in messages, reactions, statuses and the editor.
  { method: 'POST', path: /^(?:\/api)?\/emojis\/?$/ },
  // Call background presets: loaded by address into the picker and the call's video effect.
  { method: 'POST', path: /^(?:\/api)?\/calls\/admin\/backgrounds\/?$/ },
];

/**
 * Mounted once, before the routes. Uploads are marked by their route's contract
 * (clientEncryptedUploads); here only a container the ingress transit proxy sends while files are
 * not stored encrypted is refused, with the code it answers by resending the files plain.
 *
 * Downloads are marked by their route's contract (clientEncryptedDownload).
 */
export function clientFileEncryption(req: Request, res: Response, next: NextFunction): void {
  const proxyContainers = req.headers[FILE_ENCRYPTION_HEADER] === FILE_ENCRYPTION_HEADER_VALUE && req.headers[TRANSIT_PROXY_HEADER];
  if (req.method !== 'GET' && proxyContainers && !config.enc.enableStorageEncryption) {
    res.status(400).json({ error: 'Bad request', message: 'File encryption is not enabled', code: FILE_ENCRYPTION_DISABLED_CODE });
    return;
  }
  next();
}

/**
 * The download step of a route whose contract has `file: true`: a request that carries
 * `x-file-encryption: XEF1` (the caller can decrypt) gets the file back as a transit container;
 * requests without it get plaintext. The clients send the header per the route's manifest rule
 * (a route with no rule, or whose rule lists `file` as plaintext, is asked for plaintext).
 */
export function clientEncryptedDownload(): RequestHandler {
  return function clientEncryptedDownloadMiddleware(req, res, next) {
    const path = req.originalUrl.split('?')[0] ?? '';
    // A download URL answers with plaintext or a transit container depending on the header.
    res.vary(FILE_ENCRYPTION_HEADER);
    // Bot files are decrypted by the ingress transit proxy, which sets the header only with its
    // own identity header; without that the header did not come from the proxy.
    const botWithoutProxy = BOT_FILE_ROUTE.test(path) && !req.headers[TRANSIT_PROXY_HEADER];
    if (req.headers[FILE_ENCRYPTION_HEADER] !== FILE_ENCRYPTION_HEADER_VALUE || botWithoutProxy) {
      next();
      return;
    }
    // Nothing is stored encrypted: a download is served as is.
    if (!config.enc.enableStorageEncryption && !config.enc.enableStorageDecryption) {
      next();
      return;
    }
    (req as unknown as Record<symbol, boolean>)[CLIENT_FILE_ENCRYPTION] = true;
    next();
  };
}

/**
 * The upload step of a route whose contract has `unreadableFile()` fields: its files are taken as
 * the caller's transit containers, re-encrypted under the workspace storage key as they are
 * stored; plain bytes are refused (fileContainerStream.ts). The dashboard sends containers while
 * API client encryption and storage encryption are on (`browser`); a bot's files are encrypted by
 * the ingress transit proxy (`bot`). Other callers (Claw's lanes, a bot without the proxy) send
 * plaintext, stored encrypted by the backend as before.
 */
export function clientEncryptedUploads(caller: 'browser' | 'bot'): RequestHandler {
  return function clientEncryptedUploadsMiddleware(req, _res, next) {
    const containers =
      config.enc.enableStorageEncryption &&
      (caller === 'browser' ? config.enc.apiClientEncryptionEnabled : req.proxyClient?.role === 'ingress');
    if (containers) (req as unknown as Record<symbol, boolean>)[CLIENT_FILE_ENCRYPTION] = true;
    next();
  };
}

/** Whether `req`'s files travel as transit containers: a marked download, or an upload clientEncryptedUploads marked. */
export function isClientFileEncryption(req: Request): boolean {
  return (req as unknown as Record<symbol, boolean>)[CLIENT_FILE_ENCRYPTION] === true;
}

/** Whether the current request's uploads are stored unencrypted (UNENCRYPTED_FILE_WRITES). */
export function isUnencryptedFileWrite(): boolean {
  const req = currentRequest();
  if (!req) return false;
  const path = req.originalUrl.split('?')[0] ?? '';
  return UNENCRYPTED_FILE_WRITES.some(r => r.method === req.method && r.path.test(path));
}

/**
 * The transit caller of the current request when its files travel as transit containers;
 * `null` outside such a request (other routes, jobs, workers).
 */
export function clientFileCaller(): TransitCaller | null {
  const req = currentRequest();
  return req && isClientFileEncryption(req) ? transitCaller(req) : null;
}
