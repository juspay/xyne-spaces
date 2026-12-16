import { Request, Response, NextFunction } from 'express';
import { AppError } from '@/middleware/errorHandler';
import { getCryptoOperations } from '@/services/otel/cryptoMetrics';
import { logger } from '@/utils/logger';
import { getEncryptionProvider, isDekPassthrough } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption/types';
import { sdkMutatorNameFor } from '@/api/sdk/operations';

export function sanitizeForLog(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, '');
}

function hasEncryptedFields(obj: unknown): boolean {
  if (typeof obj === 'string') {
    return obj.startsWith('ENC:v1|tk-');
  }

  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (hasEncryptedFields(item)) return true;
    }
    return false;
  }

  if (obj && typeof obj === 'object') {
    for (const value of Object.values(obj)) {
      if (hasEncryptedFields(value)) return true;
    }
  }

  return false;
}

/** Requests whose transit fields the route's encryption step transforms itself (encryptedRoute). */
const transformedByRoute = new WeakSet<Request>();

/** The login step leaves this request's transit fields for the route's own transform-request. */
export function leaveBodyForRoute(req: Request): void {
  transformedByRoute.add(req);
}

/**
 * Decrypt `ENC:v1|tk-<version>|…` fields with the keys derived for the transit public key
 * the caller's session registered. Runs after authentication: the auth middlewares call
 * it in place of `next()` once `req.user` is set, rather than it being mounted globally.
 *
 * TEMPORARY, remove after the skipTransform release: every API now has a client manifest rule, and
 * clients send a skipTransform route's body as it is. This stays one release only for tabs opened
 * before it, which still encrypt the untyped bodies of /zero/push-fallback, /zero/query-fallback and
 * /workflows-v2/workflows/:id/trigger. Then delete it with decryptRequestBody and leaveBodyForRoute.
 */
export async function decryptRequestBodyMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (transformedByRoute.has(req)) return next();
  await decryptRequestBody(req, next);
}

/**
 * Requests whose mutations this middleware leaves alone: Zero pushes, and SDK v3 `/mutate` calls
 * whose op runs a Zero mutator (`runCatalogMutation`). Each of their mutations goes through
 * zero/encryptedMutation.ts prepareEncryptedMutations: a mutator with a manifest rule is
 * transformed by the encryption service before it runs, and one without a rule takes plaintext
 * args (transit ciphertext in them is refused).
 */
const ZERO_PUSH_PATHS = new Set(['/api/zero/push', '/api/zero/push-fallback']);

function isZeroPush(req: Request): boolean {
  return ZERO_PUSH_PATHS.has((req.originalUrl ?? '').split('?')[0]);
}

function runsCatalogMutation(req: Request): boolean {
  return isZeroPush(req) || sdkMutatorNameFor(req) !== undefined;
}

/**
 * Transit key registration: its `pop` and `sealedCode` are sealed for the encryption service with
 * the key being registered (shared crypto/transit-proof.ts), in the same `ENC:v1|tk-` envelope,
 * and the session has no key to open them with yet. routes/transit.ts hands them to the service
 * as they are.
 */
const TRANSIT_KEY_PROOF_PATHS = new Set(['/api/transit/register', '/api/transit/register/verify']);

function carriesTransitKeyProof(req: Request): boolean {
  const path = (req.originalUrl ?? '').split('?')[0].replace(/\/+$/, '');
  return TRANSIT_KEY_PROOF_PATHS.has(path);
}

export async function decryptRequestBody(req: Request, next: NextFunction): Promise<void> {
  try {
    const method = req.method?.toUpperCase();

    if (!['POST', 'PUT', 'PATCH'].includes(method) || !req.body || typeof req.body !== 'object') {
      return next();
    }

    if (runsCatalogMutation(req) || carriesTransitKeyProof(req) || !hasEncryptedFields(req.body)) {
      return next();
    }

    const caller = transitCaller(req);

    if (!hasTransitCaller(caller)) {
      logger.warn('[decryptionMiddleware] encrypted fields present but client transit key missing', {
        method: sanitizeForLog(method),
        path: sanitizeForLog(req.path),
      });
      getCryptoOperations().add(1, {
        operation: 'decrypt_request_body',
        status: 'error',
        reason: 'missing_client_key',
        path: req.path,
      });
      return next(new AppError('Encrypted request body requires the client transit key', 400));
    }

    logger.info('[decryptionMiddleware] encrypted fields detected in request body', {
      method: sanitizeForLog(method),
      path: sanitizeForLog(req.path),
    });

    req.body = await getEncryptionProvider().decryptRequest(req.body, caller);

    logger.info('[decryptionMiddleware] request body decrypted successfully', {
      method: sanitizeForLog(method),
      path: sanitizeForLog(req.path),
    });
  } catch (error) {
    logger.error('[decryptionMiddleware] failed to decrypt request body', {
      method: sanitizeForLog(req.method),
      path: sanitizeForLog(req.path),
      error: sanitizeForLog(error instanceof Error ? error.message : String(error)),
    });
    getCryptoOperations().add(1, {
      operation: 'decrypt_request_body',
      status: 'error',
      reason: 'decrypt_failed',
      path: sanitizeForLog(req.path),
    });
    return next(new AppError('Failed to decrypt encrypted request body', 502));
  }
  next();
}

/**
 * Whom the request's transit operations are for: the encryption service reads the `sid` of the
 * forwarded access token and uses the transit key registered for that session.
 */
export function transitCaller(req: Request): TransitCaller {
  // Proxy traffic names only the proxy: never a session token.
  if (req.proxyClient) {
    return { proxyClient: req.proxyClient };
  }
  return req.authToken ? { authToken: req.authToken } : {};
}

// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
// /**
//  * Whom a request's client-encrypted mutations are for (transitCaller: the access token, whose
//  * session's registered transit key the encryption service uses). Shared by Zero pushes and
//  * the SDK's /mutate.
//  */
// export function mutationEncryptionContext(req: Request): MutationEncryptionContext {
//   return transitCaller(req);
// }

/** Whether the request names a transit key at all (the proxy or an access token). */
export function hasTransitCaller(caller: TransitCaller): boolean {
  return Boolean(caller.proxyClient || caller.authToken);
}

/** Requests whose answer the typed framework already re-encrypted for the caller (framework/answerEncryption.ts). */
const transformedAnswers = new WeakSet<Request>();

/** The answer to `req` is already encrypted for its caller: encryptResponseBodyMiddleware sends it as it is. */
export function markAnswerTransformed(req: Request): void {
  transformedAnswers.add(req);
}

/**
 * Encrypt JSON responses for the caller's transit public key. Mounted globally: `res.json`
 * runs after the route's auth middleware, so `req.user` is already resolved. The encryption
 * service decides whether the body has fields to encrypt; when it has and the caller
 * presented no key, the response is `400 TRANSIT_KEY_REQUIRED` rather than plaintext.
 * Routes mounted with encryptedRoute re-encrypt their own response from the DEK; under DEK
 * passthrough this passes that body through.
 */
export function encryptResponseBodyMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const originalJson = res.json.bind(res);

  res.json = ((body?: unknown): Response => {
    if (!req.user?.sid || !body || typeof body !== 'object' || isDekPassthrough() || transformedAnswers.has(req)) {
      return originalJson(body);
    }

    void getEncryptionProvider()
      .encryptResponse(body, transitCaller(req))
      .then((result) => originalJson(result.body))
      .catch((error) => {
        // The service's own verdict (no client key for a body that needs encrypting) goes
        // to the client as sent, with its code.
        const { status, body: verdict } = error as { status?: unknown; body?: unknown };
        if (status === 400 && typeof (verdict as { code?: unknown } | undefined)?.code === 'string' && !res.headersSent) {
          res.status(400);
          originalJson(verdict);
          return;
        }
        logger.error('[decryptionMiddleware] failed to encrypt response body', {
          method: sanitizeForLog(req.method),
          path: sanitizeForLog(req.path),
          error: sanitizeForLog(error instanceof Error ? error.message : String(error)),
        });
        if (!res.headersSent) {
          res.status(502);
          originalJson({ error: 'Failed to encrypt response body' });
        } else {
          res.end();
        }
      });

    return res;
  }) as Response['json'];

  next();
}
