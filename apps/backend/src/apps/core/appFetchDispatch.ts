/**
 * Network half of the App Desk history pull, split from appFetchConfig so that
 * module stays pure (no fetch, no db) and unit-testable.
 *
 * Both callers of the export API go through here — the refetch loop and the
 * "test fetch" the config screen runs — so host rewriting, the SSRF guard and
 * the timeout can never drift between what an operator tests and what the
 * worker actually sends.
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

export class AppFetchForbiddenHostError extends Error {
  constructor(host: string) {
    super(
      `"${host}" is an internal service host and is not this app's own webhook host — ` +
        'a history fetch may only reach the app it belongs to',
    );
    this.name = 'AppFetchForbiddenHostError';
  }
}

/**
 * The same fetch for a caller that must not read the answer: an external https app is called
 * through the egress gateway, which seals every string of what it answers (`sealed`). Internal
 * pods, http URLs and deployments without the gateway are fetched directly, as dispatchAppFetch.
 */
export async function dispatchSealedAppFetch(
  request: SignedFetchRequest,
  timeoutMs: number,
  options: { ownWebhookUrl?: string | null } = {},
): Promise<{ response: Response; sealed: boolean }> {
  const dispatch = await prepareAppWebhookDispatch(
    request.url,
    request.init.headers as Record<string, string>,
  );
  if (dispatch.isInternal || !isEgressGatewayOn() || new URL(dispatch.url).protocol !== 'https:') {
    return { response: await dispatchAppFetch(request, timeoutMs, options), sealed: false };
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

export async function dispatchAppFetch(
  request: SignedFetchRequest,
  timeoutMs: number,
  options: { ownWebhookUrl?: string | null } = {},
): Promise<Response> {
  const requestHost = (() => {
    try {
      return new URL(request.url).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (requestHost && isInternalMappedHost(requestHost)) {
    const ownHost = (() => {
      try {
        return options.ownWebhookUrl ? new URL(options.ownWebhookUrl).hostname.toLowerCase() : '';
      } catch {
        return '';
      }
    })();
    if (requestHost !== ownHost) {
      throw new AppFetchForbiddenHostError(requestHost);
    }
  }

  const dispatch = await prepareAppWebhookDispatch(
    request.url,
    request.init.headers as Record<string, string>,
  );
  const init: RequestInit = {
    ...request.init,
    headers: dispatch.headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  // Internal pod hosts resolve to private addresses by design, so they bypass
  // the guard that exists to keep external URLs off the internal network.
  return dispatch.isInternal
    ? await fetch(dispatch.url, init)
    : await safeWebhookFetch(dispatch.url, init);
}
