import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { OrgRole, UserStatus, WorkspaceRole } from '@xyne/shared';
import { loadGuestTokenRows } from '@/bypassAcl/appGuestServices';
import type { AuthenticatedUser } from '@/types/express';
import { config } from '@/config/env';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { logger } from '@/utils/logger';

/**
 * The Spaces token an app gets for one of its guests. Its own audience keeps it off every route but
 * /api/sdk, and it is re-checked against the DB on each request so deactivation applies at once.
 */
const AUDIENCE = 'xyne-spaces-token';
const ISSUER = 'xyne';
const TTL_SECONDS = 60 * 60;

export interface GuestTokenClaims {
  sub: string;
  workspaceId: string;
  memberId: string;
  /** The installed app that issued it. */
  app: string;
}

export class GuestTokenError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
  }
}

/**
 * Guest tokens go to third-party apps, so they get their own key: a leak of it, or rotating it to
 * revoke every guest token, never reaches user sessions or the other JWT_SECRET tokens.
 * Read at call time, never at module load.
 */
function secret(): string {
  const value = config.guestToken.secret;
  if (!value || value.length < 32) {
    throw new Error('GUEST_TOKEN_SECRET environment variable is required and must be at least 32 characters');
  }
  if (value === config.jwt.secret) throw new Error('GUEST_TOKEN_SECRET must differ from JWT_SECRET');
  return value;
}

export function mintGuestToken(claims: GuestTokenClaims): { token: string; expiresAt: Date } {
  const token = jwt.sign(claims, secret(), { expiresIn: TTL_SECONDS, audience: AUDIENCE, issuer: ISSUER, jwtid: randomUUID() });
  const { exp } = jwt.decode(token) as { exp: number };
  return { token, expiresAt: new Date(exp * 1000) };
}

export function isGuestToken(token: string): boolean {
  const decoded = jwt.decode(token);
  return !!decoded && typeof decoded === 'object' && decoded.aud === AUDIENCE;
}

const VERIFY_OPTIONS: jwt.VerifyOptions = { algorithms: ['HS256'], audience: AUDIENCE, issuer: ISSUER };

/**
 * Verify with GUEST_TOKEN_SECRET. Transition only: a token whose signature fails is retried with
 * JWT_SECRET, so guest tokens minted before the switch (or by a pod still on the old code during
 * the rollout) keep working until they expire. Those live at most TTL_SECONDS, so remove this
 * fallback one TTL after GUEST_TOKEN_SECRET is live everywhere.
 */
function verifyGuestToken(token: string): GuestTokenClaims {
  try {
    return jwt.verify(token, secret(), VERIFY_OPTIONS) as GuestTokenClaims;
  } catch (err) {
    const legacySecret = config.jwt.secret;
    if (!(err instanceof jwt.JsonWebTokenError) || err.message !== 'invalid signature' || !legacySecret) throw err;
    const claims = jwt.verify(token, legacySecret, VERIFY_OPTIONS) as GuestTokenClaims;
    logger.warn('[guest-token] accepted a guest token signed with JWT_SECRET (pre-GUEST_TOKEN_SECRET)', { app: claims.app });
    return claims;
  }
}

/** The guest a token acts as: still the app's and active, and the app still installed with guests:write. */
export async function resolveGuestToken(token: string): Promise<AuthenticatedUser> {
  let claims: GuestTokenClaims;
  try {
    claims = verifyGuestToken(token);
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw new GuestTokenError('The Spaces token has expired.', 'token_expired');
    throw new GuestTokenError('The Spaces token is invalid.', 'token_invalid');
  }
  if ([claims.sub, claims.workspaceId, claims.memberId, claims.app].some((value) => typeof value !== 'string')) {
    throw new GuestTokenError('The Spaces token is invalid.', 'token_invalid');
  }

  const { user, member, install, bot, permissions } = await loadGuestTokenRows(claims);
  if (
    !user ||
    !member ||
    !install ||
    !bot ||
    user.workspaceId !== claims.workspaceId ||
    bot.workspaceId !== claims.workspaceId ||
    user.orgMemberId !== claims.memberId ||
    user.role !== WorkspaceRole.GUEST ||
    !user.providerUserId.startsWith(`app:${install.id}:`)
  ) {
    throw new GuestTokenError('The Spaces token is invalid.', 'token_invalid');
  }
  if (bot.status !== UserStatus.ACTIVE || !permissions.includes('guests:write')) {
    throw new GuestTokenError('The app that issued this token can no longer manage guests.', 'app_revoked');
  }
  if (user.status !== UserStatus.ACTIVE || user.leftAt || member.leftAt) {
    throw new GuestTokenError('This user is deactivated.', 'user_deactivated');
  }
  if (!isEmailDomainAllowed(user.email)) {
    throw new GuestTokenError('This email domain is not allowed.', 'email_domain_not_allowed');
  }

  return {
    id: user.id,
    googleId: user.providerUserId,
    email: user.email,
    name: user.name,
    displayName: user.displayName,
    workspaceId: user.workspaceId,
    role: user.role,
    orgRole: OrgRole.GUEST,
    memberId: member.memberId,
    authProvider: user.authProvider,
  };
}
