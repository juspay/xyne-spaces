/**
 * Request plumbing for /api/sdk: correlation, the per-call log line, and the
 * single error envelope.
 *
 * Every response leaving this API — success or failure — passes through here, so
 * the shape a caller sees, and the one line that records it, are decided in one
 * file rather than at each endpoint.
 */

import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { ZodError } from 'zod';
import type { SdkRouteSteps } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { rateLimitOnce } from '@/middleware/rateLimiters';
import { REQUEST_ID_HEADER, type ApiErrorBody } from './errors';
import { logger } from '@/utils/logger';
import type { CustomRequest } from '@/types/express';
import { SdkApiError, toSdkApiError } from './errors';
import { controllerError } from './controllerError';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Correlation id echoed on every response and embedded in error envelopes. */
      apiRequestId?: string;
      /**
       * What this request ran, for the call log: an SDK operation id
       * (`messages.send`) or, for a path-addressed direct route, its pattern
       * (`GET /search`). Set by whichever handler resolves it.
       */
      sdkCall?: { op: string; kind: 'query' | 'mutator' | 'direct' | 'unknown' };
      /** The error `errorHandler` answered with, so the call log can carry its code and cause. */
      sdkError?: SdkApiError;
    }
  }
}

/**
 * The request's correlation id, echoed on success and failure alike.
 *
 * Reuses the id `requestLogger` already stamped on every log line for this
 * request (taken from the same `X-Request-Id` header, or minted there), so the id
 * a caller reads from an error envelope finds every line the request produced —
 * auth, the call log, and anything the mutator logged. Minting a second id here
 * would not even show up: the logger's context overwrites a payload `requestId`.
 */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const inbound = req.header(REQUEST_ID_HEADER);
  const id =
    (req as CustomRequest).requestId ??
    (inbound && inbound.length <= 200 ? inbound : `req_${randomUUID()}`);
  req.apiRequestId = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
}

/** The requests whose call log line is already set up. */
const logging = new WeakSet<Request>();

/**
 * One structured line per /api/sdk call, written when the response finishes.
 *
 * Every field comes from the server — the verified session, the resolved
 * operation, the status written — never from a header the caller could set.
 * Bodies are never logged: arguments and results carry message text, emails and
 * ticket content. A 4xx is a warning and a 5xx an error, with the cause attached,
 * so this is also the only error log the API writes.
 *
 * Covers requests rejected before an operation resolved (auth failures, unknown
 * paths) too; their `op` is absent and `path` says what was asked for.
 */
export function callLog(req: Request, res: Response, next: NextFunction): void {
  // Once per request: an operation id that runs a direct route goes through that route's steps too.
  if (logging.has(req)) {
    next();
    return;
  }
  logging.add(req);
  const startedAt = Date.now();
  let logged = false;

  const write = (aborted: boolean): void => {
    if (logged) return;
    logged = true;

    const status = aborted ? 499 : res.statusCode;
    const error = req.sdkError;
    const payload = {
      requestId: req.apiRequestId,
      userId: req.user?.id,
      workspaceId: req.user?.workspaceId,
      op: req.sdkCall?.op,
      kind: req.sdkCall?.kind,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status,
      code: error?.code,
      durationMs: Date.now() - startedAt,
      ...(aborted ? { aborted: true } : {}),
      ...(error && status >= 500 ? { err: error.cause ?? error } : {}),
    };

    if (status >= 500) logger.error('[sdk] call', payload);
    else if (status >= 400) logger.warn('[sdk] call', payload);
    else logger.info('[sdk] call', payload);
  };

  res.once('finish', () => write(false));
  // A client that hangs up first never sees a status; record that it left.
  res.once('close', () => write(!res.writableFinished));
  next();
}

/**
 * Wrap an async endpoint so a rejected promise reaches `errorHandler` instead of
 * becoming an unhandled rejection, and so schema failures arrive as validation
 * errors rather than as a generic 500.
 */
export function handle(
  fn: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch((err: unknown) => {
      next(err instanceof ZodError ? SdkApiError.validation(err) : err);
    });
  };
}

/**
 * Terminal error mapper — the only place a status code is written.
 *
 * Every failure carries a real status and a stable `code`. 5xx messages are
 * replaced with a generic string so database and SQL detail never reaches a
 * caller; the underlying cause is logged against the request id instead.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const apiError = err instanceof SdkApiError ? err : toSdkApiError(err);
  res.status(apiError.status).json(envelope(req, apiError));
}

/**
 * The error envelope for `apiError`. `unavailable` (503) is a deliberate answer whose message tells
 * the caller what to do (upgrade the SDK); only real failures get the generic text.
 */
function envelope(req: Request, apiError: SdkApiError): ApiErrorBody {
  const isServerError = apiError.status >= 500 && apiError.code !== 'unavailable';
  // Logged by `callLog` once the response finishes, alongside the call it failed.
  req.sdkError = apiError;
  return {
    error: {
      code: apiError.code,
      ...(apiError.reason ? { reason: apiError.reason } : {}),
      message: isServerError ? 'An unexpected error occurred.' : apiError.message,
      ...(apiError.details ? { details: apiError.details } : {}),
      request_id: req.apiRequestId ?? 'unknown',
      retryable: apiError.retryable,
    },
  };
}

/** Whether `body` is the SDK's error envelope already. */
function isEnvelope(body: unknown): boolean {
  const error = (body as { error?: unknown } | null)?.error;
  return !!error && typeof error === 'object' && 'request_id' in error && 'code' in error;
}

/** The responses whose refusals are put in the envelope already (refusalsInEnvelope). */
const enveloped = new WeakSet<Response>();

/**
 * A typed route's steps write some refusals themselves, in the product's shape: a request that
 * breaks its contract, a route with no manifest rule, the encryption service's verdict (409
 * `ENC_MANIFEST_STALE`, which the SDK refetches its rules on), a controller's ContractError. On an
 * SDK API route each leaves as the SDK error for its status, in the envelope, with the refusal's
 * `code` as its `reason`. A rate limit's refusal becomes `rate_limited`.
 */
export function refusalsInEnvelope(req: Request, res: Response, next: NextFunction): void {
  res.locals.onRateLimited = (pass: NextFunction): void =>
    pass(new SdkApiError('rate_limited', 'Too many requests of this kind; wait a minute, then retry.'));
  if (!enveloped.has(res)) {
    enveloped.add(res);
    const json = res.json.bind(res);
    res.json = ((body?: unknown): Response => {
      if (res.statusCode < 400 || isEnvelope(body)) return json(body);
      const apiError = controllerError(res.statusCode, body);
      res.status(apiError.status);
      return json(envelope(req, apiError));
    }) as Response['json'];
  }
  next();
}

/** A body-parser or other client error Express marks as safe to show (bad JSON, a body over the limit). */
function exposedClientError(err: unknown): { status: number; message: string } | undefined {
  const e = err as { expose?: unknown; status?: unknown; statusCode?: unknown; message?: unknown } | null;
  const status = e?.status ?? e?.statusCode;
  if (e?.expose !== true || typeof status !== 'number' || status >= 500) return undefined;
  return { status, message: typeof e.message === 'string' ? e.message : 'Bad request.' };
}

/**
 * The SDK API route's answer to an error a step passes on: an SdkApiError as it is; a product
 * route's deliberate client error (an AppError, an upload limit, bad JSON) as the SDK error for its
 * status; anything else as `errorHandler` maps it.
 */
export const routeErrorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (err instanceof AppError && err.statusCode < 500) {
    errorHandler(controllerError(err.statusCode, { message: err.message, code: err.code }), req, res, next);
    return;
  }
  if (err instanceof multer.MulterError) {
    errorHandler(controllerError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, { message: err.message, code: err.code }), req, res, next);
    return;
  }
  const exposed = exposedClientError(err);
  if (exposed) {
    errorHandler(controllerError(exposed.status, { message: exposed.message }), req, res, next);
    return;
  }
  errorHandler(err, req, res, next);
};

/**
 * Whether a request writes, for the `sdkWrite` limit: fixed for most addresses, decided per request
 * for one that serves both (the Claw relay, whose POSTs include reads).
 */
export type SdkWrite = boolean | ((req: Request) => boolean);

/**
 * The SDK API's steps for one of its routes (framework SdkRouteSteps): the request id and call log,
 * refusals in the envelope, the caller's rate limits (every request under `sdk`, a `write` under
 * `sdkWrite` too, each once per request; right after the login, so counted per user and before an
 * upload is read), and the route's own checks before its contract's and its answer's shape.
 */
export function sdkRouteSteps(
  own: { before?: readonly RequestHandler[]; unwrap?: (body: unknown) => unknown; write?: SdkWrite } = {},
): SdkRouteSteps {
  const write = own.write ?? false;
  return {
    start: [requestId, callLog, refusalsInEnvelope],
    limit: [
      rateLimitOnce('sdk'),
      ...(write === false ? [] : [rateLimitOnce('sdkWrite', write === true ? undefined : write)]),
    ],
    before: [...(own.before ?? [])],
    ...(own.unwrap ? { unwrap: own.unwrap } : {}),
    errors: routeErrorHandler,
  };
}
