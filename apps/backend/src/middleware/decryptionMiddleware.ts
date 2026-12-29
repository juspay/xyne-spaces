import { Request, Response, NextFunction } from 'express';
import { logger } from '@/utils/logger';
import { getEncryptionProvider } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption/types';
import { currentRequest } from '@/database/tenant/context';
import type { MutationEncryptionContext } from '@/zero/encryptedMutation';

export function sanitizeForLog(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, '');
}

/**
 * Whom the request's transit operations are for: the proxy, or else (`{}`) the request's user, whose
 * access token every call made in the request sends as `x-scope-token` (services/scopeHeaders.ts).
 */
export function transitCaller(req: Request): TransitCaller {
  return req.proxyClient ? { proxyClient: req.proxyClient } : {};
}

/**
 * Whom a request's client-encrypted mutations are for (transitCaller: the request's user, whose
 * login's registered transit key is used). Shared by Zero pushes and
 * the SDK's /mutate.
 */
export function mutationEncryptionContext(req: Request): MutationEncryptionContext {
  return transitCaller(req);
}

/**
 * Whether `caller` names a transit key at all: the proxy, another login (`recipient`), or the user of the
 * current request (its access token).
 */
export function hasTransitCaller(caller: TransitCaller): boolean {
  return Boolean(caller.proxyClient || caller.recipient || hasRequestUserToken());
}

/** Whether the current request has a user's access token (sent as `x-scope-token`), outside proxy traffic. */
export function hasRequestUserToken(): boolean {
  const req = currentRequest();
  return Boolean(req?.authToken && !req.proxyClient);
}

/** Requests whose answer the typed framework already re-encrypted for the caller (framework/answerEncryption.ts). */
const transformedAnswers = new WeakSet<Request>();

/** The answer to `req` is already encrypted for its caller: encryptResponseBodyMiddleware sends it as it is. */
export function markAnswerTransformed(req: Request): void {
  transformedAnswers.add(req);
}

/**
 * Encrypt JSON responses for the caller's transit public key (transform-response: stored values
 * of the caller's workspace and named plaintext fields). Mounted globally: `res.json` runs after
 * the route's auth middleware, so `req.user` is already resolved. The encryption service decides
 * whether the body has anything to encrypt; when it has and the caller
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
    // A signed-in session's answer, and a pinned proxy's (Claw, the transit proxies), are encrypted for that caller.
    if (!req.user || !(req.user.sid || req.proxyClient) || !body || typeof body !== 'object' || transformedAnswers.has(req)) {
      return originalJson(body);
    }

    void getEncryptionProvider()
      .transformResponse(body, transitCaller(req), req.user.workspaceId)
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
