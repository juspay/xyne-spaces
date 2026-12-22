import { SdkApiError } from './errors';

/** The fields of a refusal the envelope carries itself (message, reason), or that mean nothing to an SDK caller. */
const REFUSAL_FIELDS = new Set(['error', 'message', 'code', 'success', 'timestamp']);

/**
 * A product route's refusal (its status and body) as the SDK error for that status. The body's
 * machine-readable `code` (e.g. TRANSIT_KEY_REQUIRED, CANVAS_REV_CONFLICT) is kept as the reason,
 * which the SDK reads to recover.
 */
export function controllerError(status: number, body: unknown): SdkApiError {
  const payload = body as { error?: unknown; message?: unknown; code?: unknown } | undefined;
  const message =
    // A plain-text refusal (a page route's) is a string body.
    (typeof body === 'string' && body) ||
    (typeof payload?.message === 'string' && payload.message) ||
    (typeof payload?.error === 'string' && payload.error) ||
    'Request failed.';

  // A route's machine-readable code (e.g. TRANSIT_KEY_REQUIRED) is kept as the reason, which the
  // SDK reads to recover. The refusal's other fields go in `details`: what the client needs to act
  // on it (a key verification's challenge: challengeId, maskedEmail, expiresAt; attemptsLeft).
  const code = (body as { code?: unknown } | undefined)?.code;
  const extra =
    body && typeof body === 'object' && !Array.isArray(body)
      ? Object.fromEntries(Object.entries(body).filter(([key]) => !REFUSAL_FIELDS.has(key)))
      : {};
  const opts = {
    ...(typeof code === 'string' && code ? { reason: code } : {}),
    ...(Object.keys(extra).length > 0 ? { details: extra } : {}),
  };

  switch (status) {
    // 410: something the request named is gone (an expired key-verification challenge).
    case 400:
    case 409:
    case 410:
    case 413:
    case 422:
      return new SdkApiError('validation_failed', message, opts);
    case 401:
      return new SdkApiError('unauthenticated', message, opts);
    case 403:
      return new SdkApiError('forbidden', message, opts);
    case 404:
      return new SdkApiError('not_found', message, opts);
    case 429:
      return new SdkApiError('rate_limited', message, opts);
    // A deliberate 503 (e.g. ENC_NOT_CONFIGURED: client encryption is not set up here) tells the
    // caller what is missing; it is not a failure of the handler.
    case 503:
      return new SdkApiError('unavailable', message, opts);
    default:
      // A server failure's details stay in the log (cause), never in the answer.
      return new SdkApiError('internal', 'The handler failed.', { ...(opts.reason ? { reason: opts.reason } : {}), cause: body });
  }
}
