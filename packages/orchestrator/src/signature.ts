import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

/**
 * Signed requests to the orchestrator. Each caller has its own key pair: it signs every request with its private key,
 * and the orchestrator, which holds only the public keys, learns from the signature which caller sent the request and
 * serves it the routes that caller is listed for.
 *
 * Signing method: ES256 (ECDSA on curve P-256 with SHA-256), as the other service-to-service proofs in this repository.
 * A key is given as PEM, or as one line of base64 of its DER form (PKCS#8 for a private key, SPKI for a public key).
 *
 * The header is `v1.<caller>.<time in ms>.<nonce>.<SHA-256 of the body, hex>.<signature>`. The signature covers the
 * caller, the method, the path, the time, the nonce and that hash, so it is good for that one request only: it is
 * refused once it is older than MAX_AGE_MS, and a second time within that window by the process that saw it first.
 * Seen nonces are kept in the memory of each process, not shared: another replica, or this one after a restart, takes
 * the same header again until it is older than MAX_AGE_MS.
 *
 * The hash travels in the header so the signature is checked before the body is read (a request that is not a listed
 * caller's is refused without holding its body); the body is then compared with the hash.
 */

/** What a caller may be listed for: `index` is both POST /index and POST /index-files. */
export type OrchestratorRoute = 'search' | 'get' | 'index';

export const SIGNATURE_HEADER = 'x-orchestrator-signature';

const VERSION = 'v1';
const ROUTES: readonly OrchestratorRoute[] = ['search', 'get', 'index'];
const CALLER_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const TIME_PATTERN = /^[0-9]{13}$/;
const BODY_HASH_PATTERN = /^[0-9a-f]{64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const NONCE_BYTES = 16;
/** How long a signature is accepted after it was made, and how far ahead of this clock it may be. */
const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_AHEAD_MS = 60 * 1000;
/** Most nonces remembered at once; past it, the oldest are dropped first. */
const MAX_NONCES = 200_000;

function keyMaterial(text: string, kind: 'private' | 'public'): KeyObject {
  const trimmed = text.trim();
  const isPem = trimmed.includes('-----BEGIN');
  let key: KeyObject;
  if (kind === 'private') {
    key = isPem ? createPrivateKey(trimmed) : createPrivateKey({ key: Buffer.from(trimmed, 'base64'), format: 'der', type: 'pkcs8' });
  } else {
    key = isPem ? createPublicKey(trimmed) : createPublicKey({ key: Buffer.from(trimmed, 'base64'), format: 'der', type: 'spki' });
  }
  const isP256 = key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (!isP256) {
    throw new Error('an orchestrator key must be an EC P-256 key');
  }
  return key;
}

function hashOf(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

function signedText(caller: string, method: string, path: string, time: string, nonce: string, bodyHash: string): Buffer {
  return Buffer.from([VERSION, caller, method, path, time, nonce, bodyHash].join('\n'));
}

export interface RequestSigner {
  readonly caller: string;
  /** The SIGNATURE_HEADER value for one request: `body` is the text sent, `path` the request path without a query. */
  sign(method: string, path: string, body: string): string;
}

/** A signer for `caller` (its name in the orchestrator's list) with its private key. */
export function createRequestSigner(caller: string, privateKey: string): RequestSigner {
  if (!CALLER_PATTERN.test(caller)) {
    throw new Error('the orchestrator caller name must be lowercase letters, digits and dashes');
  }
  const key = keyMaterial(privateKey, 'private');
  return {
    caller,
    sign(method, path, body) {
      const time = String(Date.now());
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      const bodyHash = hashOf(body);
      const signature = sign('sha256', signedText(caller, method, path, time, nonce, bodyHash), { key, dsaEncoding: 'ieee-p1363' });
      return [VERSION, caller, time, nonce, bodyHash, signature.toString('base64url')].join('.');
    },
  };
}

export interface CallerEntry {
  key: KeyObject;
  routes: ReadonlySet<OrchestratorRoute>;
}

/**
 * The orchestrator's list of callers, from JSON: `{ "<caller>": { "key": "<public key>", "routes": ["search", "get"] } }`.
 * Throws on anything else, so a bad list stops the start.
 */
export function parseCallers(json: string): Map<string, CallerEntry> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('the orchestrator callers list must be JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('the orchestrator callers list must be a JSON object');
  }
  const callers = new Map<string, CallerEntry>();
  for (const [caller, value] of Object.entries(parsed as Record<string, unknown>)) {
    const { key, routes } = (value ?? {}) as { key?: unknown; routes?: unknown };
    if (!CALLER_PATTERN.test(caller) || typeof key !== 'string' || !Array.isArray(routes) || routes.length === 0) {
      throw new Error(`the orchestrator callers list has a bad entry for '${caller}'`);
    }
    for (const route of routes) {
      if (!ROUTES.includes(route as OrchestratorRoute)) {
        throw new Error(`the orchestrator callers list names an unknown route for '${caller}'`);
      }
    }
    callers.set(caller, { key: keyMaterial(key, 'public'), routes: new Set(routes as OrchestratorRoute[]) });
  }
  if (callers.size === 0) {
    throw new Error('the orchestrator callers list is empty');
  }
  return callers;
}

/** A request whose header is a listed caller's signature for it, for a route that caller may use. Its body is not read yet. */
export interface SignatureClaim {
  caller: string;
  /** The SHA-256 (hex) the caller signed for the body. */
  bodyHash: string;
}

export interface RequestVerifier {
  /**
   * The claim a header makes for this request: null when it is malformed, names no listed caller or not for `route`, is
   * out of time, is not that caller's signature for the method and path, or was used before.
   */
  claim(header: string | undefined, route: OrchestratorRoute, method: string, path: string): SignatureClaim | null;
  /** Whether `body` is the one the claim was signed for. */
  accept(claim: SignatureClaim, body: string): boolean;
}

export function createRequestVerifier(callers: Map<string, CallerEntry>, now: () => number = Date.now): RequestVerifier {
  /** Nonce -> when it stops mattering, for this process only. Insertion order is time order, so the oldest are first. */
  const seen = new Map<string, number>();

  function forget(time: number): void {
    for (const [nonce, until] of seen) {
      if (until > time && seen.size <= MAX_NONCES) {
        break;
      }
      seen.delete(nonce);
    }
  }

  function claim(header: string | undefined, route: OrchestratorRoute, method: string, path: string): SignatureClaim | null {
    const parts = (header ?? '').split('.');
    if (parts.length !== 6) {
      return null;
    }
    const [version, caller, time, nonce, bodyHash, signature] = parts as [string, string, string, string, string, string];
    const wellFormed =
      version === VERSION &&
      TIME_PATTERN.test(time) &&
      NONCE_PATTERN.test(nonce) &&
      BODY_HASH_PATTERN.test(bodyHash) &&
      SIGNATURE_PATTERN.test(signature);
    if (!wellFormed) {
      return null;
    }
    const entry = callers.get(caller);
    if (!entry || !entry.routes.has(route)) {
      return null;
    }
    const current = now();
    const age = current - Number(time);
    if (age > MAX_AGE_MS || age < -MAX_AHEAD_MS) {
      return null;
    }
    const text = signedText(caller, method, path, time, nonce, bodyHash);
    if (!verify('sha256', text, { key: entry.key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))) {
      return null;
    }
    forget(current);
    const id = `${caller}.${nonce}`;
    if (seen.has(id)) {
      return null;
    }
    seen.set(id, Number(time) + MAX_AGE_MS + MAX_AHEAD_MS);
    return { caller, bodyHash };
  }

  function accept(given: SignatureClaim, body: string): boolean {
    return timingSafeEqual(Buffer.from(hashOf(body)), Buffer.from(given.bodyHash));
  }

  return { claim, accept };
}
