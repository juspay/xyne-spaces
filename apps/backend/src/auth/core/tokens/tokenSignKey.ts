import { config } from '@/config/env';
import { ed25519KeyFromSeed, ed25519PublicKeyFromHex, signEdJws, verifyEdJws, type Ed25519Key } from '@/auth/core/tokens/edJws';

/**
 * The backend's two token keys, each a 64 hex Ed25519 seed, read only here:
 *
 * - `user`: USER_TOKEN_SIGNING_KEY signs users' access tokens (typ `xyne-access`, auth/core/tokens/jwtService.ts) and
 *   Claw user tokens (typ `xyne-claw-user`, auth/core/tokens/clawUserToken.ts).
 * - `scope`: SCOPE_TOKEN_SIGNING_KEY signs scope tokens (typ `enc-scope`, auth/core/tokens/scopeToken.ts), the
 *   backend's statement of which workspace an internal call or a queued job works in.
 *
 * A process without a key verifies with its public half (USER_TOKEN_VERIFY_KEY, SCOPE_TOKEN_VERIFY_KEY, 64 hex
 * raw public keys): workers hold the scope public key alone, to check the token their job was queued with. The
 * backend's API pods hold both signing keys.
 */
export type TokenKind = 'user' | 'scope';

type Configured = { seed: string; publicHex: string; sign: Ed25519Key | null; verify: Pick<Ed25519Key, 'publicKey'> | null };

const configured: Partial<Record<TokenKind, Configured>> = {};

/** The env names of `kind`'s keys, for error messages. */
export function tokenKeyEnv(kind: TokenKind): { signing: string; verify: string } {
  return kind === 'user'
    ? { signing: 'USER_TOKEN_SIGNING_KEY', verify: 'USER_TOKEN_VERIFY_KEY' }
    : { signing: 'SCOPE_TOKEN_SIGNING_KEY', verify: 'SCOPE_TOKEN_VERIFY_KEY' };
}

function keys(kind: TokenKind): Configured {
  const seed = kind === 'user' ? config.internal.userTokenSigningKey : config.internal.scopeTokenSigningKey;
  const publicHex = kind === 'user' ? config.internal.userTokenVerifyKey : config.internal.scopeTokenVerifyKey;
  const have = configured[kind];
  if (have?.seed === seed && have.publicHex === publicHex) return have;
  const sign = seed ? ed25519KeyFromSeed(seed) : null;
  const verify = sign ?? (publicHex ? ed25519PublicKeyFromHex(publicHex) : null);
  return (configured[kind] = { seed, publicHex, sign, verify });
}

/** The key that signs `kind` tokens, parsed once; null where its signing key is not set. */
export function tokenSignKey(kind: TokenKind): Ed25519Key | null {
  return keys(kind).sign;
}

/**
 * The public half that verifies `kind` tokens: the signing key's where it is set, else the verify key; null when
 * neither is set.
 */
export function tokenVerifyKey(kind: TokenKind): Pick<Ed25519Key, 'publicKey'> | null {
  return keys(kind).verify;
}

/** `claims` signed as a compact JWS of type `typ` with `kind`'s key. Throws when the key is not set. */
export function signToken(kind: TokenKind, typ: string, claims: object): string {
  const key = tokenSignKey(kind);
  if (!key) throw new Error(`${tokenKeyEnv(kind).signing} is not set`);
  return signEdJws(typ, claims, key);
}

/**
 * The claims of `token` when it is a `typ` token signed with `kind`'s key (signature and `typ` checked, claims
 * not); null otherwise, and where neither of `kind`'s keys is set.
 */
export function verifySignedToken(kind: TokenKind, token: string, typ: string): Record<string, unknown> | null {
  const key = tokenVerifyKey(kind);
  return key ? verifyEdJws(token, typ, key) : null;
}
