import { Request, Response, NextFunction } from 'express';
import { AppError } from '@/middleware/errorHandler';
import { getCryptoOperations } from '@/services/otel/cryptoMetrics';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from '@/services/encryption';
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

/**
 * Requests whose mutations decryptRequestBody leaves alone: Zero pushes, and SDK v3 `/mutate` calls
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

export async function decryptRequestBody(req: Request, next: NextFunction): Promise<void> {
  try {
    const method = req.method?.toUpperCase();

    if (!['POST', 'PUT', 'PATCH'].includes(method) || !req.body || typeof req.body !== 'object') {
      return next();
    }

    if (runsCatalogMutation(req) || !hasEncryptedFields(req.body)) {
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
  if (req.authToken) return { authToken: req.authToken };
  // a service call with no session (claw-auth on the internal routes) may name Claw's lane: the answer is sealed to that key.
  const lane = clawTransitLane(req);
  return lane ? { proxyClient: lane } : {};
}

const CLAW_TRANSIT_LANE_HEADER = 'x-claw-transit-lane';

/**
 * A Claw lane a request asks for (`x-claw-transit-lane: <version>`): its answer is encrypted to that pinned Claw key
 * (encryption-rust `proxyClient: { role: "claw" }`). An agent's request names the data plane's, claw-auth its own.
 */
export function clawTransitLane(req: Request): Request['proxyClient'] {
  const lane = req.headers[CLAW_TRANSIT_LANE_HEADER];
  return typeof lane === 'string' && /^\d{1,9}$/.test(lane) ? { role: 'claw', version: Number(lane) } : undefined;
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
 * An answer the answer step already converted (answerEncryption.ts) passes through. An error
 * answer the service cannot encrypt because the caller has no transit key yet (one registering
 * its key, or one the gate refused) goes as it is: it holds no stored data, and the refusal must
 * not turn into TRANSIT_KEY_REQUIRED.
 */
export function encryptResponseBodyMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const originalJson = res.json.bind(res);

  res.json = ((body?: unknown): Response => {
    if (!req.user?.sid || !body || typeof body !== 'object' || transformedAnswers.has(req)) {
      return originalJson(body);
    }

    void getEncryptionProvider()
      .encryptResponse(body, transitCaller(req))
      .then((result) => originalJson(result.body))
      .catch((error) => {
        // The service's own verdict (no client key for a body that needs encrypting) goes
        // to the client as sent, with its code.
        const { status, body: verdict } = error as { status?: unknown; body?: unknown };
        if (res.statusCode >= 400 && (verdict as { code?: unknown } | undefined)?.code === 'TRANSIT_KEY_REQUIRED' && !res.headersSent) {
          originalJson(body);
          return;
        }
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
