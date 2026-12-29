/**
 * Network half of the App Desk history pull, split from appFetchConfig so that
 * module stays pure (no fetch, no db) and unit-testable.
 *
 * The refetch loop calls the export API through here, so host rewriting, the SSRF
 * guard and the timeout live in one place.
 */

import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { isInternalMappedHost, prepareAppWebhookDispatch } from './appUrlResolver';
import { safeWebhookFetch } from '@/utils/ssrfGuard';
import type { SignedFetchRequest } from './appFetchConfig';

/**
 * Largest export page Xyne will read.
 */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

export class AppFetchResponseTooLargeError extends Error {
  constructor(bytes: number | null) {
    super(
      `export response exceeds the ${Math.round(MAX_RESPONSE_BYTES / 1024 / 1024)}MB limit` +
        (bytes === null ? '' : ` (${bytes} bytes)`),
    );
    this.name = 'AppFetchResponseTooLargeError';
  }
}

/**
 * Read a response body with a hard byte ceiling, aborting the stream as soon as
 * it is exceeded rather than buffering the whole thing first.
 */
export async function readCappedText(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new AppFetchResponseTooLargeError(declared);
  }
  if (!response.body) return await response.text();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AppFetchResponseTooLargeError(null);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Why a history fetch may not call `url`, or null. Only an external https app is called: not an
 * internal service host, not plain http. A URL that does not parse yet (a template) is null.
 */
export function fetchUrlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return 'The fetch URL must be https';
  const host = parsed.hostname.toLowerCase();
  return isInternalMappedHost(host) ? `"${host}" is an internal service host: a history fetch cannot call it` : null;
}

export class AppFetchForbiddenUrlError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = 'AppFetchForbiddenUrlError';
  }
}

/**
 * One export request. It goes through the egress gateway, which seals every string of what the
 * app answers (`sealed`); only a deployment without the gateway calls the app directly.
 */
export async function dispatchSealedAppFetch(
  request: SignedFetchRequest,
  timeoutMs: number,
): Promise<{ response: Response; sealed: boolean }> {
  const problem = fetchUrlProblem(request.url);
  if (problem) throw new AppFetchForbiddenUrlError(problem);
  // Also the SSRF guard; a URL that does not parse fails here.
  const dispatch = await prepareAppWebhookDispatch(
    request.url,
    request.init.headers as Record<string, string>,
  );
  if (!isEgressGatewayOn()) {
    const init = { ...request.init, headers: dispatch.headers, signal: AbortSignal.timeout(timeoutMs) };
    return { response: await safeWebhookFetch(dispatch.url, init), sealed: false };
  }
  const answer = await sendExternal({
    direct: { url: dispatch.url, method: request.init.method, headers: dispatch.headers },
    // The signature covers these exact bytes.
    body: typeof request.init.body === 'string' ? request.init.body : '',
    rawBody: true,
    timeoutMs,
    operation: 'app-desk-export',
  });
  // A Response, so status, Retry-After and the size cap are handled as for a direct fetch.
  const bodyless = answer.status === 204 || answer.status === 304;
  return {
    response: new Response(bodyless ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: answer.headers,
    }),
    sealed: true,
  };
}
