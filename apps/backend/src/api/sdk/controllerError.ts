import { SdkApiError } from './errors';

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
  // SDK reads to recover.
  const code = (body as { code?: unknown } | undefined)?.code;
  const opts = typeof code === 'string' && code ? { reason: code } : {};

  switch (status) {
    case 400:
    case 409:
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
    default:
      return new SdkApiError('internal', 'The handler failed.', { ...opts, cause: body });
  }
}
