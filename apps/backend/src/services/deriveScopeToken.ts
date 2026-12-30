import { config } from '@/config/env';
import { SCOPE_TOKEN_HEADER } from '@/services/encryption/scopeToken';
import { formatParent, type Parent } from '@/services/scopeParent';

/** The backend's route that derives a child record's scope token from a running job's (api/internal-api/scope-token). */
export const DERIVE_SCOPE_TOKEN_PATH = '/internal/scope-token/derive';

const DERIVE_TIMEOUT_MS = 10_000;

/**
 * Derived tokens kept, least recently used dropped first. A scope token has no expiry, so the same running token
 * and child always derive the same answer: a hit never has to be checked again.
 */
const MAX_CACHED = 5_000;

const derived = new Map<string, string>();
/** Requests on the way, so concurrent calls for the same child share one. */
const inFlight = new Map<string, Promise<string>>();

/** `gone`: the parent's row is being deleted and may be missing (registry.ts JobParent). */
type DeriveOptions = { gone?: boolean };

const keyOf = (runningToken: string, parent: Parent, gone?: boolean): string => `${formatParent(parent)}${gone ? ' gone' : ''}\n${runningToken}`;

function remember(key: string, token: string): void {
  derived.delete(key);
  derived.set(key, token);
  if (derived.size > MAX_CACHED) {
    const oldest = derived.keys().next().value;
    if (oldest !== undefined) derived.delete(oldest);
  }
}

/** The token already derived from `runningToken` for `parent`, if any (no request is made). */
export function cachedDerivedScopeToken(runningToken: string, parent: Parent, { gone }: DeriveOptions = {}): string | undefined {
  const key = keyOf(runningToken, parent, gone);
  const token = derived.get(key);
  if (token !== undefined) remember(key, token);
  return token;
}

/**
 * A scope token for `parent`, derived by the backend from `runningToken` (the scope token of the job being run):
 * for a worker, which holds no signing key, queuing a job for (or calling a service about) another record than its
 * own. The backend checks that `parent` is in the running token's workspace; a `gone` parent's row may also be
 * missing (the token is for the running token's workspace). Called with the internal service key
 * (`x-s2s-key`, INTERNAL_S2S_KEY) at INTERNAL_BACKEND_URL (default: BACKEND_URL). Answers are cached, and concurrent calls for the same token and
 * parent share one request. Throws when the backend refuses or cannot be reached (nothing is cached then).
 */
export function deriveScopeToken(runningToken: string, parent: Parent, { gone }: DeriveOptions = {}): Promise<string> {
  const cached = cachedDerivedScopeToken(runningToken, parent, { gone });
  if (cached !== undefined) return Promise.resolve(cached);
  const key = keyOf(runningToken, parent, gone);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = requestDerivedToken(runningToken, parent, gone)
    .then((token) => {
      remember(key, token);
      return token;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

/** Empties the cache (tests). */
export function clearDerivedScopeTokens(): void {
  derived.clear();
  inFlight.clear();
}

async function requestDerivedToken(runningToken: string, parent: Parent, gone?: boolean): Promise<string> {
  const url = `${config.internalBackendUrl.replace(/\/$/, '')}${DERIVE_SCOPE_TOKEN_PATH}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-s2s-key': config.internalS2sKey,
      [SCOPE_TOKEN_HEADER]: runningToken,
    },
    body: JSON.stringify({ parent: formatParent(parent), ...(gone && { gone: true }) }),
    signal: AbortSignal.timeout(DERIVE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Deriving a scope token for ${formatParent(parent)} failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { scopeToken?: unknown };
  if (typeof body.scopeToken !== 'string' || !body.scopeToken) {
    throw new Error(`Deriving a scope token for ${formatParent(parent)} gave no token`);
  }
  return body.scopeToken;
}
