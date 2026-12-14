import { Request, Response, NextFunction } from 'express';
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
import {
  getEncryptionProvider,
  isDekPassthrough,
  runWithDekPassthrough,
} from '@/services/encryption';
import type { TransitCaller } from '@/services/encryption';
import { decryptRequestBody, hasTransitCaller, sanitizeForLog, transitCaller } from './decryptionMiddleware';
import { measureEncTransform, recordEncTransformRefused, recordEncTransformSkipped } from '@/services/otel/transformRequestMetrics';

/**
 * Everything a route whose body is under a client manifest rule runs, in order:
 *
 * 1. enterDekPassthrough: the rest of the request runs with DEK passthrough on, so the
 *    Prisma encryption extension leaves storage ciphertext in the rows it returns.
 * 2. transformRequest: transit ciphertext (CEK) in the body becomes workspace-DEK ciphertext
 *    (encryption service /internal/transit/transform-request); the handler never sees
 *    plaintext of a MASTER_DEK field.
 * 3. makeBodyUnreadable: the contract's `unreadableString()` fields are wrapped in
 *    `UnreadableString`, whatever they hold by now (ciphertext or plaintext), so the handler
 *    reads them only through reveal().
 * 4. transformResponse: the JSON response's storage ciphertext becomes transit ciphertext
 *    for the caller (encryption service /internal/transit/transform-response).
 *
 * The manifest is the encryption service's alone: it picks the rule for the request and
 * runs every check against it; this file forwards the request and relays its verdict.
 *
 * Mount it after the upload middleware (multer fills req.body) and right before the handler:
 *   router.post(path, uploadMultiple, ...encryptedRoute(contract, { resolveWorkspaceId }), handler)
 */
export function encryptedRoute(contract: RequestContract, options: Omit<EncryptedRouteOptions, 'contract'>) {
  // A route whose callers come through the ingress transit proxy has no encryption step where
  // that proxy is not deployed: its callers send plaintext, as before the proxy existed.
  if (options.transitProxyIngress && !config.internal.transitProxyEnabled) {
    return [];
  }
  return [
    ...(options.dekPassthrough === false ? [] : [enterDekPassthrough]),
    transformRequest({ contract, ...options }),
    ...(options.afterTransform ? [options.afterTransform] : []),
    makeBodyUnreadable(contract),
    ...(options.transformAnswer === false ? [] : [transformResponse]),
  ];
}

/**
 * The answer half of encryptedRoute alone, for a route with no client-encrypted request field
 * whose answer carries stored content: the request runs with DEK passthrough (rows keep their
 * workspace-DEK ciphertext), and the JSON answer is re-encrypted for the caller's transit key
 * (transform-response: stored ciphertext, and plaintext fields the encryption service's config
 * names). The caller must be one transformResponse serves (a session with a transit key, or the
 * ingress transit proxy).
 *
 * `transformAnswer: false` leaves the re-encryption out (the passthrough alone): the typed
 * framework re-encrypts every answer itself as it sends it (framework/answerEncryption.ts).
 */
export function encryptedAnswer(options: { transformAnswer?: boolean } = {}) {
  return options.transformAnswer === false ? [enterDekPassthrough] : [enterDekPassthrough, transformResponse];
}

export type EncryptedRouteOptions = {
  /** This route's request shape. */
  contract: RequestContract;
  /** Workspace whose DEK the encrypted fields are stored under: the one the row belongs to. */
  resolveWorkspaceId: (req: Request) => Promise<string>;
  /**
   * The route's callers are bots behind the ingress transit proxy (Xyne Apps). The encryption
   * step runs only where that proxy is deployed (TRANSIT_PROXY_ENABLED); off, the route
   * takes plaintext. requireTransitProxyIngress (on /api/apps) refuses callers that do not
   * match the setting.
   */
  transitProxyIngress?: boolean;
  /**
   * Runs right after the body is transformed and before its unreadable fields are wrapped:
   * where the typed framework checks the fields' form and derives facts of plaintext ones.
   */
  afterTransform?: (req: Request, res: Response, next: NextFunction) => void;
  /**
   * Whether step 4 (transformResponse) is added. The typed framework passes false: it re-encrypts
   * every answer itself as it sends it (framework/answerEncryption.ts), so this would do it twice.
   */
  transformAnswer?: boolean;
  /**
   * Whether step 1 (enterDekPassthrough) is added. False for a body with no encrypted field: it
   * goes through its rule, and the handler reads rows as it did before.
   */
  dekPassthrough?: boolean;
  /**
   * The address the encryption service's rules name this route by, when it is served at another
   * one too (a Claw user call names its Claw app route). Default: the request's own.
   */
  ruleAddress?: (req: Request) => string;
  /** The route's name (`routeNames` in @xyne/spec): the encryption service picks its rule by it. */
  operation?: string;
};

/** Entity type of the keys the Prisma encryption extension writes rows under. */
const WORKSPACE_ENTITY_TYPE = 'WORKSPACE';

function enterDekPassthrough(req: Request, _res: Response, next: NextFunction): void {
  if (config.enc.enableDbEncryption && config.enc.apiClientEncryptionEnabled && (req.user?.sid || req.proxyClient)) {
    runWithDekPassthrough(() => next());
    return;
  }
  next();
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
 * Per-route counterpart of decryptRequestBodyMiddleware. It runs after the upload
 * middleware: express.json() skips multipart, so `req.body` is still undefined when the
 * auth middleware runs and is only filled in by multer. Checks the body against the
 * route's contract, then has the encryption service transform it. With DB encryption off
 * there is no DEK to re-encrypt under, so it decrypts to plaintext as before.
 */
function transformRequest(options: EncryptedRouteOptions) {
  const contractDerived = derivedNames(options.contract);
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

    // Shape check against the route's contract. passthrough() on purpose: keys the
    // contract does not list are allowed for now. Only validates; req.body is not replaced
    // with the parsed (coerced) value.
    const parsed = options.contract.schema.passthrough().safeParse(req.body ?? {});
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
    // The response goes back as transit ciphertext, so the caller's key must be known first.
    const caller = transitCaller(req);
    if (!hasTransitCaller(caller)) {
      recordEncTransformRefused({ ...labels, stage: 'before', code: 'TRANSIT_KEY_REQUIRED' });
      getCryptoOperations().add(1, {
        operation: 'transform_request_body',
        status: 'error',
        reason: 'missing_client_key',
        path: sanitizeForLog(req.path),
      });
      res.status(400).json({
        error: 'Encrypted route requires the client transit key',
        code: 'TRANSIT_KEY_REQUIRED',
      });
      return;
    }
    return transformRequestBody(req, res, next, options, caller, contractDerived);
  };
}

/**
 * Transform transit-encrypted fields by their manifest rule instead of decrypting them:
 * `MASTER_DEK` fields come back as workspace-DEK ciphertext the Prisma extension stores
 * as-is, `NONE` fields as plaintext. The controller never sees a MASTER_DEK plaintext.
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
    // A request with no body still goes through its rule (an empty body), so a route without a
    // rule is refused even when it sends nothing.
    const sent = req.body && typeof req.body === 'object' ? req.body : {};
    const entityId = await options.resolveWorkspaceId(req);
    const labels = { kind: 'api', name: options.operation ?? 'unnamed' } as const;
    const { body, derived } = await measureEncTransform(labels, () => getEncryptionProvider().transformRequest({
      body: sent,
      ...caller,
      method: req.method,
      path: options.ruleAddress ? options.ruleAddress(req) : req.originalUrl,
      ...(options.operation ? { operation: options.operation } : {}),
      contractDerived,
      entityId,
      entityType: WORKSPACE_ENTITY_TYPE,
    }));
    req.body = body;
    // The checks after this step count their refusals as the answer's (stage `after`).
    res.locals.encTransformRequest = labels.name;

    // Facts the encryption service extracted from the plaintext; validated before any
    // consumer trusts them in place of parsing `content`.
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
    // The encryption service's verdict on the request (stale manifest, rule violation,
    // contract drift): it carries a `code`, and goes to the client as the service sent it.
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

/**
 * Re-encrypt the response from the DEK to the caller's transit key. Only under DEK
 * passthrough: otherwise the global encryptResponseBodyMiddleware handles the response as
 * on any other route. Installed after it, so this wrapper runs first and hands the transit
 * ciphertext to it, which then passes it through unchanged.
 */
function transformResponse(req: Request, res: Response, next: NextFunction): void {
  const caller = transitCaller(req);
  if (!isDekPassthrough() || !(req.user?.sid || req.proxyClient) || !hasTransitCaller(caller)) {
    return next();
  }

  const originalJson = res.json.bind(res);
  res.json = ((body?: unknown): Response => {
    if (!body || typeof body !== 'object') {
      return originalJson(body);
    }

    void getEncryptionProvider()
      .transformResponse(body, caller)
      .then((result) => originalJson(result.body))
      .catch((error) => {
        logger.error('[encryptedRoute] failed to transform response body', {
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
