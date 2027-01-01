import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { verifyHs256 } from '@/auth/core/verify';

// Shares JWT_SECRET with session JWTs (aud=xyne-user); the distinct audience keeps either from passing as the other.
const ISSUER = 'xyne';
const AUDIENCE = 'xyne-pending-auth';
const TTL = '10m';

export interface PendingAuthClaims {
  email?: string;
  name?: string;
  picture?: string;
  googleId?: string;
  providerUserId?: string;
  provider?: string;
  refreshToken?: string | null;
  accessToken?: string | null;
  accessTokenExpiry?: string | null;
  tokenKey?: string;
}

export function signPendingAuthToken(claims: PendingAuthClaims): string {
  return jwt.sign(claims, config.jwt.secret, {
    expiresIn: TTL,
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithm: 'HS256',
  });
}

/** Claims of a valid pending-auth token, or null for anything else (including session JWTs). */
export function verifyPendingAuthToken(token: string): PendingAuthClaims | null {
  try {
    return verifyHs256(token, config.jwt.secret, { issuer: ISSUER, audience: AUDIENCE }) as PendingAuthClaims;
  } catch {
    return null;
  }
}

export interface MicrosoftPendingAuthIdentity {
  providerUserId: string;
  email: string;
  name: string;
  picture?: string;
}

/**
 * Invitation acceptance needs the verified identity. Provider tokens remain in
 * Redis and this JWT carries only their short-lived lookup key.
 */
export function signMicrosoftInvitationPendingAuthToken(
  identity: MicrosoftPendingAuthIdentity,
  tokenKey: string,
): string {
  return signPendingAuthToken({
    ...identity,
    provider: 'MICROSOFT',
    tokenKey,
  });
}
