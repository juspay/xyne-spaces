import { config } from '@/config/env';
import { ed25519KeyFromSeed, signEdJws, verifyEdJws, type Ed25519Key } from '@/services/edJws';

/**
 * The backend's one token key (TOKEN_SIGNING_KEY, a 64 hex Ed25519 seed). It signs scope tokens (typ
 * `enc-scope`, services/encryption/scopeToken.ts), users' access tokens (typ `xyne-access`,
 * services/jwtService.ts) and Claw user tokens (typ `xyne-claw-user`, services/clawUserToken.ts); the
 * backend verifies the last two with its public half. Set on the backend's API pods only: workers carry the
 * tokens their jobs were queued with and never get it.
 */
let configured: { seed: string; key: Ed25519Key | null } | undefined;

/** The key, parsed once; null when TOKEN_SIGNING_KEY is not set. */
export function tokenSignKey(): Ed25519Key | null {
  const seed = config.internal.tokenSigningKey;
  if (configured?.seed !== seed) configured = { seed, key: seed ? ed25519KeyFromSeed(seed) : null };
  return configured.key;
}

/** `claims` signed as a compact JWS of type `typ`. Throws when the key is not set. */
export function signToken(typ: string, claims: object): string {
  const key = tokenSignKey();
  if (!key) throw new Error('TOKEN_SIGNING_KEY is not set');
  return signEdJws(typ, claims, key);
}

/** The claims of `token` when it is a `typ` token this key signed; null otherwise (claims are not checked). */
export function verifySignedToken(token: string, typ: string): Record<string, unknown> | null {
  const key = tokenSignKey();
  return key ? verifyEdJws(token, typ, key) : null;
}
