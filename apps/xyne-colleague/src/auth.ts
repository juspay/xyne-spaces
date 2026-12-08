// Only Spaces may drive the colleague. Each control request carries Spaces' service assertion,
// the same one claw-auth checks (apps/backend/src/claw/serviceAuth.ts): an ES256 JWT, typ
// "xyne-service+jwt", from iss "xyne-spaces" to aud "xyne-colleague", bound to the request's method
// and path, at most 120 s long, used once.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { CFG } from './config.ts';

const TYP = 'xyne-service+jwt';
const MAX_LIFETIME_S = 120;
const SKEW_S = 30;

const keys = new Map<string, KeyObject>(
  Object.entries(JSON.parse(CFG.spacesPublicKeys || '{}') as Record<string, string>)
    .map(([kid, pem]) => [kid, createPublicKey(pem.replace(/\\n/g, '\n'))]),
);
export const authConfigured = keys.size > 0;

// jti -> exp, so an assertion works once. One process: a map is enough.
const used = new Map<string, number>();
setInterval(() => { const now = Date.now() / 1000; for (const [jti, exp] of used) if (exp + SKEW_S < now) used.delete(jti); }, 60_000).unref();

const part = (s: string): Record<string, unknown> => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;

/** Why the assertion is refused, or null when it is good for this request. */
export function refuse(assertion: string | undefined, method: string, path: string): string | null {
  if (!assertion) return 'missing service assertion';
  const [h, p, s] = assertion.split('.');
  if (!h || !p || !s) return 'malformed service assertion';
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try { header = part(h); claims = part(p); } catch { return 'malformed service assertion'; }
  const key = keys.get(String(header.kid));
  if (header.alg !== 'ES256' || header.typ !== TYP || !key) return 'unknown signer';
  if (!verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))) return 'bad signature';
  const now = Date.now() / 1000;
  const { iss, aud, iat, exp, jti, htm, htu } = claims;
  if (iss !== 'xyne-spaces' || aud !== 'xyne-colleague') return 'wrong issuer or audience';
  if (typeof iat !== 'number' || typeof exp !== 'number' || exp - iat > MAX_LIFETIME_S || iat > now + SKEW_S || exp < now - SKEW_S) return 'expired';
  if (htm !== method || htu !== path) return 'assertion is for another request';
  if (typeof jti !== 'string' || used.has(jti)) return 'assertion already used';
  used.set(jti, exp);
  return null;
}
