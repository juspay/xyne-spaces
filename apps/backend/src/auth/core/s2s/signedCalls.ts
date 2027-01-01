/**
 * Service-to-service authentication without a shared key.
 *
 * Each service (Spaces, claw-auth, the xyne-claw runtime, y-sweet, mTLS) holds only its own
 * ES256 private key and signs a short assertion per request; receivers hold the
 * senders' public keys, one set per sender, so one service's key can never
 * sign as another. Each assertion:
 *   - lives at most 120 s (senders use 60 s),
 *   - is single-use (its jti is recorded in Redis; refused if Redis is down), except on y-sweet's validate route,
 *   - is bound to one request: `htm` (method) and `htu` (path) must match.
 *
 * Header `x-service-assertion: <JWT>`, typ "xyne-service+jwt", ES256, kid.
 * Claims { iss <service>, aud <service>, iat, exp, jti, htm, htu, qh, bh }: `qh` (SHA-256 hex of the
 * query string) binds a query when the request has one, so facts sent in it are signed; `bh`
 * (SHA-256 hex of the body's exact bytes) binds the body when the sender signs it and the receiver
 * asks for it (the encryption service, both ways, and the call agent): a token can't be moved onto another body.
 * `sth` (base64url, unpadded, SHA-256 of the exact `x-scope-token` value) is added when the call sends a scope
 * token, so that token is signed together with the call it was sent on.
 *
 * It proves only which service is calling. It never names a user: user-scoped
 * work goes through agent app tokens (claw/agentApps.ts) or delegation tokens.
 */

import { createHash, randomUUID } from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { KeyObject } from 'crypto';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import {
  SPACES_ISSUER,
  bodyHash,
  callAgentPublicKey,
  clawRuntimePublicKey,
  clawServicePublicKey,
  encryptionServicePublicKey,
  mtlsServicePublicKey,
  signEncryptionJwt,
  signMtlsJwt,
  signSpacesJwt,
  signYSweetJwt,
  spacesPublicKey,
  verifyEs256,
  type JwtPayload,
  ysweetPublicKey,
} from '@/auth/core/s2s/serviceKeys';

export type ServiceName = 'xyne-spaces' | 'xyne-claw-auth' | 'xyne-claw' | 'xyne-ysweet' | 'xyne-encryption' | 'xyne-mtls-auth' | 'xyne-call-agent';
export const SERVICE_ASSERTION_HEADER = 'x-service-assertion';
export const SERVICE_ASSERTION_TYP = 'xyne-service+jwt';
const SELF: ServiceName = SPACES_ISSUER as ServiceName;
const LIFETIME_SECONDS = 60;
const MAX_LIFETIME_SECONDS = 120;
const REPLAY_TTL_SECONDS = MAX_LIFETIME_SECONDS + 60;

/** Public keys allowed to sign as each caller. */
const ISSUER_KEYS: Partial<Record<ServiceName, (kid: string) => KeyObject | undefined>> = {
  'xyne-claw-auth': clawServicePublicKey,
  'xyne-claw': clawRuntimePublicKey,
  // Spaces calling its own internal callbacks (e.g. the PR-check button).
  'xyne-spaces': spacesPublicKey,
  'xyne-ysweet': ysweetPublicKey,
  'xyne-encryption': encryptionServicePublicKey,
  'xyne-mtls-auth': mtlsServicePublicKey,
  'xyne-call-agent': callAgentPublicKey,
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      clawService?: { iss: ServiceName; kid: string; jti: string };
    }
  }
}

/** Path the assertion must name: the request path without query string. */
function requestPath(req: Request): string {
  return (req.originalUrl || req.url || '').split('?')[0] ?? '';
}

const queryHash = (query: string): string => createHash('sha256').update(query).digest('hex');

function unverifiedIssuer(raw: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(raw.split('.')[1] ?? '', 'base64url').toString('utf8')) as { iss?: unknown };
    return typeof payload.iss === 'string' ? payload.iss : undefined;
  } catch {
    return undefined;
  }
}

type AssertionResult = { ok: true; iss: ServiceName; kid: string; jti: string } | { ok: false; status: 401 | 503 };

/**
 * Checks a request's service assertion: one of `allow` signed it, for this method and path, once.
 * `singleUse: false` makes no Redis claim, for a read-only route that is called often. `body`: the
 * request body's exact bytes, which the assertion's `bh` must then name. `query`: the request's raw query
 * string, which the assertion's `qh` must name when the caller signed one (not every caller does).
 */
export async function verifyServiceAssertion(
  header: string | string[] | undefined,
  method: string,
  path: string,
  allow: ServiceName[],
  { singleUse = true, body, query }: { singleUse?: boolean; body?: Uint8Array; query?: string } = {}
): Promise<AssertionResult> {
  const raw = (Array.isArray(header) ? header[0] : header) ?? '';
  // The issuer picks which key set to verify with; it is then checked as a signed claim.
  const iss = unverifiedIssuer(raw) as ServiceName | undefined;
  const resolver = iss && allow.includes(iss) ? ISSUER_KEYS[iss] : undefined;
  if (!iss || !resolver) {
    logger.warn('[ServiceAuth] caller not allowed', { iss: iss ?? '(none)', method, path });
    return { ok: false, status: 401 };
  }
  const result = verifyEs256(raw, resolver, {
    issuer: iss,
    audience: SELF,
    typ: SERVICE_ASSERTION_TYP,
    maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') {
    logger.warn('[ServiceAuth] assertion rejected', { reason: result, iss, method, path });
    return { ok: false, status: 401 };
  }
  const { header: h, payload } = result;
  const jti = typeof payload.jti === 'string' ? payload.jti : '';
  const otherQuery = query !== undefined && payload.qh !== undefined && payload.qh !== queryHash(query);
  if (!jti || payload.htm !== method || payload.htu !== path || otherQuery || (body !== undefined && payload.bh !== bodyHash(body))) {
    logger.warn('[ServiceAuth] assertion not bound to this request', { iss, method, path });
    return { ok: false, status: 401 };
  }
  if (!singleUse) return { ok: true, iss, kid: String(h.kid), jti };

  // Single use. If Redis can't answer we refuse rather than accept a possible replay.
  let fresh: boolean;
  try {
    fresh = await redisService.set(`service-assertion:${jti}`, '1', REPLAY_TTL_SECONDS, true);
  } catch (error) {
    logger.error('[ServiceAuth] replay check unavailable', { error: error instanceof Error ? error.message : String(error) });
    return { ok: false, status: 503 };
  }
  if (!fresh) {
    logger.warn('[ServiceAuth] assertion replayed', { iss, jti });
    return { ok: false, status: 401 };
  }
  return { ok: true, iss, kid: String(h.kid), jti };
}

/** Only the listed services may call this route. Sets req.clawService. */
export function authenticateService(...allow: ServiceName[]) {
  return serviceGate(allow);
}

/** As authenticateService, for a caller that signs the body too: its bytes (`rawBody`) must be the ones it signed. */
export function authenticateServiceBody(caller: ServiceName, rawBody: (req: Request) => Uint8Array | undefined) {
  return serviceGate([caller], (req) => rawBody(req) ?? new Uint8Array());
}

function serviceGate(allow: ServiceName[], body?: (req: Request) => Uint8Array) {
  return async function authenticateServiceMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const result = await verifyServiceAssertion(req.headers[SERVICE_ASSERTION_HEADER], req.method, requestPath(req), allow, {
      query: (req.originalUrl || req.url || '').split('?').slice(1).join('?'),
      body: body?.(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.status === 503 ? 'Service unavailable' : 'Unauthorized' });
      return;
    }
    req.clawService = { iss: result.iss, kid: result.kid, jti: result.jti };
    next();
  };
}

/** claw-auth only (agent app tokens, registration, directory). */
export const authenticateClawService = authenticateService('xyne-claw-auth');

/** The key Spaces signs with for `aud`: y-sweet, the encryption service and the mTLS service each have their own. */
const SIGNER_FOR: Partial<Record<ServiceName, (payload: JwtPayload, typ: string) => string | undefined>> = {
  'xyne-ysweet': signYSweetJwt,
  'xyne-encryption': signEncryptionJwt,
  'xyne-mtls-auth': signMtlsJwt,
};
const SIGNING_KEY_NAME: Partial<Record<ServiceName, string>> = {
  'xyne-ysweet': 'Y_SWEET_BACKEND_PRIVATE_KEY',
  'xyne-encryption': 'SERVICE_SIGNING_KEY',
  'xyne-mtls-auth': 'MTLS_SPACES_PRIVATE_KEY',
};

/** `sth`: SHA-256 of the exact `x-scope-token` value sent, base64url without padding. */
export function scopeTokenHash(scopeToken: string): string {
  return createHash('sha256').update(scopeToken).digest('base64url');
}

/**
 * A one-shot assertion from Spaces to `aud`, or undefined when Spaces has no signing key for it. `path`
 * may carry a query: it is bound by its hash (`qh`), the path without it (`htu`). `body`, when given,
 * is bound by its hash (`bh`); `scopeToken`, the `x-scope-token` value the call sends, by its hash (`sth`).
 */
export function signServiceAssertion(
  aud: ServiceName,
  method: string,
  path: string,
  body?: string | Uint8Array,
  scopeToken?: string
): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  const at = path.indexOf('?');
  const query = at === -1 ? '' : path.slice(at + 1);
  const signJwt = SIGNER_FOR[aud] ?? signSpacesJwt;
  return signJwt(
    {
      // The encryption service doesn't read it: it knows the pod by the key its kid names.
      iss: SELF,
      aud,
      iat: now,
      exp: now + LIFETIME_SECONDS,
      jti: randomUUID(),
      htm: method.toUpperCase(),
      htu: at === -1 ? path : path.slice(0, at),
      ...(query ? { qh: queryHash(query) } : {}),
      ...(body !== undefined ? { bh: bodyHash(body) } : {}),
      ...(scopeToken ? { sth: scopeTokenHash(scopeToken) } : {}),
    },
    SERVICE_ASSERTION_TYP
  );
}

/**
 * Headers proving Spaces is calling `url` (its path and query) with `method`, and with exactly `body`
 * and the `x-scope-token` value `scopeToken` when given. Throws when Spaces can't sign (fail closed).
 */
export function serviceAuthHeaders(
  aud: ServiceName,
  method: string,
  url: string,
  body?: string | Uint8Array,
  scopeToken?: string
): Record<string, string> {
  const path = /^https?:\/\//i.test(url) ? (({ pathname, search }) => `${pathname}${search}`)(new URL(url)) : url;
  const token = signServiceAssertion(aud, method, path, body, scopeToken);
  if (!token) throw new Error(`Spaces signing key not configured (${SIGNING_KEY_NAME[aud] ?? 'CLAW_DELEGATION_PRIVATE_KEY'}); cannot call ${aud}`);
  return { [SERVICE_ASSERTION_HEADER]: token };
}

/** Authenticates y-sweet's own calls (e.g. /internal/ysweet/validate), which have no user session, by its signed service assertion. */
export const requireYSweetServerToken = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const path = (req.originalUrl || req.url).split('?')[0] ?? '';
  // y-sweet asks every 10 s per open canvas, so no Redis claim here.
  const result = await verifyServiceAssertion(req.headers[SERVICE_ASSERTION_HEADER], req.method, path, ['xyne-ysweet'], {
    singleUse: false,
  });
  if (!result.ok) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
};
