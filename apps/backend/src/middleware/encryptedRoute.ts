import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '@/middleware/errorHandler';
import { getCryptoOperations } from '@/services/otel/cryptoMetrics';
import { fieldsWithFacts, recordApiFactsDerived, recordApiFactsError } from '@/services/otel/apiMetrics';
import { logger } from '@/utils/logger';
import {
  derivedFactsSchema,
  derivedNames,
  makeUnreadable,
} from '@xyne/spec';
import type { RequestContract } from '@xyne/spec';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption';
import { decryptRequestBody, hasTransitCaller, sanitizeForLog, transitCaller } from './decryptionMiddleware';
import { measureEncTransform, recordEncTransformRefused, recordEncTransformSkipped } from '@/services/otel/transformRequestMetrics';

/**
 * The steps of a request whose manifest rule does not skip transform-request (framework/api.ts
 * encryptionSteps), in order:
 * 1. transformRequest: the encryption service turns the body's CEK fields into DEK (nothing when
 *    client encryption is off).
 * 2. afterTransform: the framework's field check and facts.
 * 3. makeBodyUnreadable: the `unreadableString()` fields become UnreadableString.
 * A bot route where the ingress transit proxy is not deployed has no step 1: its bots send
 * plaintext straight to the backend, with no transit key to transform with.
 */
export function encryptedRoute(contract: RequestContract, options: EncryptedRouteOptions): RequestHandler[] {
  const botWithoutProxy = options.transitProxyIngress && !config.internal.transitProxyEnabled;
  return [
    botWithoutProxy ? skippedWithoutProxy(options.operation) : transformRequest(contract, options),
    options.afterTransform,
    makeBodyUnreadable(contract),
  ];
}

export type EncryptedRouteOptions = {
  /** The route's name (`routeNames` in @xyne/spec): the encryption service picks its rule by it. */
  operation: string | undefined;
  /** Workspace whose DEK the encrypted fields are stored under: the one the row belongs to. None for a `guest` route whose access check names none. */
  resolveWorkspaceId: (req: Request) => Promise<string | undefined>;
  /** The route's callers are bots behind the ingress transit proxy (Xyne Apps). */
  transitProxyIngress: boolean;
  /** The framework's field check and facts, right after the transform. */
  afterTransform: RequestHandler;
  /**
   * The contract's plaintext list in its exact form (`requestPathsOf` in @xyne/spec): the encryption
   * service refuses the request when the route's manifest rule lists anything else. Left out where
   * the body is not an object, which a rule's list cannot describe.
   */
  contractPlaintext?: readonly string[];
};

/** Entity type of the keys the Prisma encryption extension writes rows under. */
const WORKSPACE_ENTITY_TYPE = 'WORKSPACE';

/** A bot route's body where the ingress transit proxy is not deployed: counted as skipped. */
function skippedWithoutProxy(operation: string | undefined): RequestHandler {
  return (_req, _res, next) => {
    recordEncTransformSkipped({ kind: 'api', name: operation ?? 'unnamed', reason: 'transit_proxy_off' });
    next();
  };
}

/** Last step before the handler, on every path through transformRequest (encryption on or off). */
function makeBodyUnreadable(contract: RequestContract) {
  return function makeBodyUnreadableMiddleware(req: Request, _res: Response, next: NextFunction): void {
    if (contract.unreadableFields.length > 0 && req.body && typeof req.body === 'object') {
      req.body = makeUnreadable(contract, req.body);
    }
    next();
  };
}

/**
 * Runs after the upload middleware (multer fills `req.body` for multipart). Checks the body's shape against the
 * route's contract (keys it does not list are allowed; req.body is not replaced), then has the
 * encryption service transform it; the caller's transit key must be known, as the answer goes
 * back under it. With DB encryption off there is no DEK to re-encrypt under, so it decrypts to
 * plaintext as before.
 */
function transformRequest(contract: RequestContract, options: EncryptedRouteOptions) {
  const contractDerived = derivedNames(contract);
  const labels = { kind: 'api', name: options.operation ?? 'unnamed' } as const;
  return async function transformRequestMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!config.enc.apiClientEncryptionEnabled) {
      recordEncTransformSkipped({ ...labels, reason: 'client_encryption_off' });
      return next();
    }

    const parsed = contract.schema.passthrough().safeParse(req.body ?? {});
    if (!parsed.success) {
      recordEncTransformRefused({ ...labels, stage: 'before', code: 'ENC_CONTRACT_VIOLATION' });
      res.status(400).json({
        error: 'Request body does not match its contract',
        code: 'ENC_CONTRACT_VIOLATION',
        issues: parsed.error.issues,
      });
      return;
    }

    if (!config.enc.enableDbEncryption) {
      recordEncTransformSkipped({ ...labels, reason: 'db_encryption_off' });
      return decryptRequestBody(req, next);
    }
    // A caller with no transit key (another service, a guest without the proxy) cannot encrypt:
    // its body goes on as sent, and the field check refuses ciphertext or plaintext where the
    // contract says otherwise; only a sensitive field it sends in plaintext is stored that way.
    const caller = transitCaller(req);
    if (!hasTransitCaller(caller)) {
      recordEncTransformSkipped({ ...labels, reason: 'no_transit_key' });
      return next();
    }
    return transformRequestBody(req, res, next, options, caller, contractDerived);
  };
}

/**
 * Transform transit-encrypted fields by their manifest rule instead of decrypting them:
 * `MASTER_DEK` fields come back as workspace-DEK ciphertext the Prisma extension stores
 * as-is, `NONE` fields as plaintext. The controller never sees a MASTER_DEK plaintext. A request
 * with no body goes through its rule too (an empty body). Facts the service extracted are
 * validated before anything trusts them, and its verdict on a refused request (stale manifest,
 * rule violation, contract drift) goes to the client as the service sent it.
 */
async function transformRequestBody(
  req: Request,
  res: Response,
  next: NextFunction,
  options: EncryptedRouteOptions,
  caller: TransitCaller,
  contractDerived: Record<string, string[]>,
): Promise<void> {
  try {
    const sent = req.body && typeof req.body === 'object' ? req.body : {};
    const entityId = await options.resolveWorkspaceId(req);
    const labels = { kind: 'api', name: options.operation ?? 'unnamed' } as const;
    const { body, derived } = await measureEncTransform(labels, () => getEncryptionProvider().transformRequest({
      body: sent,
      ...caller,
      method: req.method,
      path: req.originalUrl,
      ...(options.operation ? { operation: options.operation } : {}),
      contractDerived,
      ...(options.contractPlaintext ? { contractPlaintext: [...options.contractPlaintext] } : {}),
      ...(entityId ? { entityId, entityType: WORKSPACE_ENTITY_TYPE } : {}),
    }));
    req.body = body;
    res.locals.encTransformRequest = labels.name;

    if (derived !== undefined) {
      const parsedDerived = derivedFactsSchema.safeParse(derived);
      if (!parsedDerived.success) {
        logger.error('[encryptedRoute] encryption service returned invalid derived facts', {
          method: sanitizeForLog(req.method),
          path: sanitizeForLog(req.path),
          issues: parsedDerived.error.issues,
        });
        recordApiFactsError({ side: 'body', source: 'enc-rust' });
        recordEncTransformRefused({ ...labels, stage: 'after', code: 'ENC_DERIVED_INVALID' });
        getCryptoOperations().add(1, {
          operation: 'transform_request_body',
          status: 'error',
          reason: 'derived_invalid',
          path: sanitizeForLog(req.path),
        });
        res.status(400).json({
          error: 'Derived content facts from the encryption service are invalid',
          code: 'ENC_DERIVED_INVALID',
        });
        return;
      }
      req.derived = parsedDerived.data;
    }
    recordApiFactsDerived({ side: 'body', source: 'enc-rust', columns: fieldsWithFacts(req.derived) });

    logger.info('[encryptedRoute] request body transformed', {
      method: sanitizeForLog(req.method),
      path: sanitizeForLog(req.path),
    });
  } catch (error) {
    if (error instanceof AppError) {
      return next(error);
    }
    const { status, body } = error as { status?: unknown; body?: unknown };
    const code = (body as { code?: unknown } | undefined)?.code;
    recordApiFactsError({ side: 'body', source: 'enc-rust' });
    if (typeof status === 'number' && typeof code === 'string') {
      getCryptoOperations().add(1, {
        operation: 'transform_request_body',
        status: 'error',
        reason: code,
        path: sanitizeForLog(req.path),
      });
      res.status(status).json(body);
      return;
    }
    logger.error('[encryptedRoute] failed to transform request body', {
      method: sanitizeForLog(req.method),
      path: sanitizeForLog(req.path),
      error: sanitizeForLog(error instanceof Error ? error.message : String(error)),
    });
    getCryptoOperations().add(1, {
      operation: 'transform_request_body',
      status: 'error',
      reason: 'transform_failed',
      path: sanitizeForLog(req.path),
    });
    return next(new AppError('Failed to transform encrypted request body', 502));
  }
  next();
}
