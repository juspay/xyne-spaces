import type { NextFunction, Request, Response } from 'express';
import { FILE_ENCRYPTION_HEADER, FILE_ENCRYPTION_HEADER_VALUE, isClientEncryptedFileRoute } from '@xyne/shared';
import { config } from '@/config/env';
import { currentRequest } from '@/database/tenant/context';
import type { TransitCaller } from '@/services/encryption';
import { transitCaller } from './decryptionMiddleware';
import { API_PREFIX, productRouteOf } from '@/framework/contractGate';

const CLIENT_FILE_ENCRYPTION = Symbol('clientFileEncryption');
/** Bot file routes, whose files only the ingress transit proxy encrypts and decrypts (a workflow's run and wait uploads too). */
const BOT_FILE_ROUTE = /^\/api\/apps\/(?:files|ticket|workflows)\//;
/** 400 code for an encrypted upload while file encryption is off (the transit proxy retries plain). */
const FILE_ENCRYPTION_DISABLED_CODE = 'FILE_ENCRYPTION_DISABLED';

/** The route `req` is for: an SDK API address that serves a product route (mountSdkCopy) is that route. */
function routeOf(req: Request): { method: string; path: string } {
  const product = req.apiContract ? productRouteOf(req.apiContract) : undefined;
  return product ? { method: product.method, path: `${API_PREFIX}${product.path}` } : { method: req.method, path: req.originalUrl.split('?')[0] ?? '' };
}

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
 * Mounted once, before the routes. On every route but @xyne/shared's PLAINTEXT_FILE_ROUTES
 * (the list the dashboard encrypts and decrypts by), a request that carries
 * `x-file-encryption: XEF1` has its uploads as the client's transit containers (re-encrypted
 * under the workspace storage key by the encryption service) and gets encrypted downloads back
 * as transit containers for the client to decrypt. The dashboard sends the header only with
 * multipart uploads that hold files and with file downloads; requests without it (mobile,
 * Electron, JSON calls) and the plaintext routes keep sending and receiving plaintext.
 */
export function clientFileEncryption(req: Request, res: Response, next: NextFunction): void {
  const { method, path } = routeOf(req);
  if (!isClientEncryptedFileRoute(method, path)) {
    next();
    return;
  }
  // A download URL answers with plaintext or a transit container depending on the header.
  if (req.method === 'GET') res.vary(FILE_ENCRYPTION_HEADER);
  if (req.headers[FILE_ENCRYPTION_HEADER] !== FILE_ENCRYPTION_HEADER_VALUE) {
    next();
    return;
  }
  if (!config.enc.enableDbEncryption) {
    // Nothing is stored encrypted: a download is served as is. An upload's container could
    // not be stored readable, so it is refused with a code the transit proxy answers by
    // resending the files plain (the dashboard does not encrypt while this is off).
    if (req.method === 'GET') {
      next();
      return;
    }
    res.status(400).json({ error: 'Bad request', message: 'File encryption is not enabled', code: FILE_ENCRYPTION_DISABLED_CODE });
    return;
  }
  (req as unknown as Record<symbol, boolean>)[CLIENT_FILE_ENCRYPTION] = true;
  next();
}

/**
 * Whether `req` came through clientFileEncryption with the header set. Bot files are encrypted only
 * by the transit proxy or Claw's data plane on its lane, which authenticateApp (after this
 * middleware) names in req.proxyClient; without it the header did not come from either.
 */
export function isClientFileEncryption(req: Request): boolean {
  if ((req as unknown as Record<symbol, boolean>)[CLIENT_FILE_ENCRYPTION] !== true) return false;
  return !(BOT_FILE_ROUTE.test(routeOf(req).path) && !req.proxyClient);
}

/** Whether the current request's uploads are stored unencrypted (UNENCRYPTED_FILE_WRITES). */
export function isUnencryptedFileWrite(): boolean {
  const req = currentRequest();
  if (!req) return false;
  const { method, path } = routeOf(req);
  return UNENCRYPTED_FILE_WRITES.some(r => r.method === method && r.path.test(path));
}

/**
 * The transit caller of the current request when its files travel as transit containers;
 * `null` outside such a request (other routes, jobs, workers).
 */
export function clientFileCaller(): TransitCaller | null {
  const req = currentRequest();
  return req && isClientFileEncryption(req) ? transitCaller(req) : null;
}
