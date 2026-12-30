import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger';
import { config } from '../config/env';
import { decodeJwsUnverified } from './edJws';
import { signToken, tokenSignKey, verifySignedToken } from './tokenSignKey';
import { ACCESS_TOKEN_TYP } from './encryption/scopeToken';

export interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  picture?: string;
  workspaceId: string;
  memberId: string;
  /**
   * auth_sessions.id the token was minted under; push tokens, activity and logout revocation key on it.
   * Absent only on the JWT handed to an SDK at device-flow approval (api/sdk/auth-sso/auth-sso.controller.ts), which
   * has no auth session of its own until the SDK's first refresh.
   */
  sid?: string;
  /**
   * auth_session_workspace_access.id: the session's login to this workspace; the client's
   * transit key is registered under it. Absent whenever `sid` is.
   */
  wsa?: string;
  providerUserId?: string;
  provider?: string;
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string;
}

/**
 * HS256 access tokens issued at or after this are refused, whatever their claims say. Every access token since
 * the switch to EdDSA is signed with the token key, so none legitimately carries a later `iat`. Once this date plus
 * JWT_EXPIRATION_SECONDS has passed, no HS256 token can still be valid: delete the whole HS256 path then
 * (this constant, verifyLegacy, isLegacyAccessToken, reissueLegacyToken and their callers in middleware/auth.ts
 * and zero/server.ts).
 */
export const LEGACY_HS256_ISSUED_BEFORE = new Date('2027-02-01T00:00:00Z');

export class JwtService {
  private readonly issuer = 'xyne';
  private readonly audience = 'xyne-user';
  private resolvedSecret: string | null = null;

  private get secret(): string {
    if (this.resolvedSecret) return this.resolvedSecret;
    const secret = config.jwt.secret;
    if (!secret || secret.length < 32) {
      throw new Error('JWT_SECRET environment variable is required and must be at least 32 characters');
    }
    this.resolvedSecret = secret;
    return secret;
  }

  /**
   * Seconds a JWT may live: the configured lifetime, but never past `sessionExpiry`.
   * Pass the result to both generateToken and the token cookie's maxAge so the two always match.
   * Zero or negative once the session has expired: the JWT is born expired, the cookie deleted.
   */
  getAccessTokenLifetimeSeconds(sessionExpiry?: Date): number {
    if (!sessionExpiry) return config.jwt.expirationSeconds;

    const secondsUntilSessionExpiry = Math.floor((sessionExpiry.getTime() - Date.now()) / 1000);
    return Math.min(config.jwt.expirationSeconds, secondsUntilSessionExpiry);
  }

  /**
   * Generate a JWT token with the specified payload.
   * @param expiresInSeconds From getAccessTokenLifetimeSeconds when renewing an existing session.
   */
  generateToken(
    payload: Omit<JwtPayload, 'iat' | 'exp' | 'iss' | 'aud'>,
    expiresInSeconds: number = config.jwt.expirationSeconds
  ): string {
    try {
      const iat = Math.floor(Date.now() / 1000);
      // Signed with the token key (EdDSA, typ `xyne-access`, services/tokenSignKey.ts): anyone with its public
      // half can check a token, no one without the key can make one.
      const token = signToken(ACCESS_TOKEN_TYP, {
        sub: payload.sub,
        email: payload.email,
        name: payload.name,
        picture: payload.picture,
        workspaceId: payload.workspaceId,
        memberId: payload.memberId,
        sid: payload.sid,
        wsa: payload.wsa,
        providerUserId: payload.providerUserId,
        provider: payload.provider,
        iat,
        exp: iat + expiresInSeconds,
        aud: this.audience,
        iss: this.issuer,
      });

      logger.info(`JWT token generated for user: ${payload.sub} (member: ${payload.memberId})`);
      return token;
    } catch (error) {
      logger.error('Error generating JWT token:', error);
      throw new Error('Failed to generate JWT token');
    }
  }

  /**
   * Verify and decode an access token: EdDSA, typ `xyne-access`, signed with the token key; or,
   * until isLegacyAccessToken is removed, an HS256 one signed with JWT_SECRET.
   */
  verifyToken(token: string): JwtPayload {
    let decoded: JwtPayload;
    try {
      decoded = this.isLegacyAccessToken(token) ? this.verifyLegacy(token) : this.verifyEdDsa(token);
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError || (error instanceof Error && error.message === 'JWT token has expired')) {
        throw new Error('JWT token has expired');
      } else if (error instanceof jwt.JsonWebTokenError || (error instanceof Error && error.message === 'Invalid JWT token')) {
        throw new Error('Invalid JWT token');
      }
      logger.error('Error verifying JWT token:', error);
      throw new Error('Failed to verify JWT token');
    }

    const forceLogoutBefore = config.jwt.forceLogoutBefore;
    if (forceLogoutBefore && decoded.iat && decoded.iat < forceLogoutBefore) {
      throw new Error('JWT token has expired');
    }
    return decoded;
  }

  private verifyEdDsa(token: string): JwtPayload {
    if (!tokenSignKey()) throw new Error('TOKEN_SIGNING_KEY is not set');
    const claims = verifySignedToken(token, ACCESS_TOKEN_TYP);
    if (!claims) throw new Error('Invalid JWT token');
    const aud = claims.aud;
    const audienceOk = aud === this.audience || (Array.isArray(aud) && aud.includes(this.audience));
    if (claims.iss !== this.issuer || !audienceOk || typeof claims.exp !== 'number') throw new Error('Invalid JWT token');
    // As jsonwebtoken: no leeway, expired from `exp` on.
    if (Math.floor(Date.now() / 1000) >= claims.exp) throw new Error('JWT token has expired');
    return claims as unknown as JwtPayload;
  }

  /**
   * HS256 access tokens, minted before access tokens were signed with the token key. Remove this
   * (and isLegacyAccessToken, and the re-mint in middleware/auth.ts and zero/server.ts) once every such
   * token has expired: an access token lives at most JWT_EXPIRATION_SECONDS (getAccessTokenLifetimeSeconds;
   * default 15 minutes) after it is minted, so one release after the deploy that switched to EdDSA.
   * Refused as well: one with no `iat` or `exp`, one that lives longer than an access token is issued for
   * (exp - iat > JWT_EXPIRATION_SECONDS), and one issued at or after LEGACY_HS256_ISSUED_BEFORE.
   */
  private verifyLegacy(token: string): JwtPayload {
    const payload = jwt.verify(token, this.secret, {
      algorithms: ['HS256'],
      issuer: this.issuer,
      audience: this.audience,
    }) as JwtPayload;
    const { iat, exp } = payload;
    if (typeof iat !== 'number' || typeof exp !== 'number') throw new Error('Invalid JWT token');
    if (exp - iat > config.jwt.expirationSeconds) throw new Error('Invalid JWT token');
    if (iat * 1000 >= LEGACY_HS256_ISSUED_BEFORE.getTime()) throw new Error('Invalid JWT token');
    return payload;
  }

  /** Whether `token` is an HS256 access token from before the switch (see verifyLegacy). Read unverified. */
  isLegacyAccessToken(token: string): boolean {
    return decodeJwsUnverified(token)?.header.alg === 'HS256';
  }

  /**
   * Seconds the token reissued for a verified legacy token lives: until the legacy token expires, but never
   * longer than an access token is issued for (JWT_EXPIRATION_SECONDS). At least 1.
   */
  legacyReissueLifetimeSeconds(payload: JwtPayload): number {
    const left = payload.exp ? payload.exp - Math.floor(Date.now() / 1000) : config.jwt.expirationSeconds;
    return Math.max(Math.min(left, config.jwt.expirationSeconds), 1);
  }

  /**
   * A token signed with the token key for the claims of a verified legacy token, expiring when it does or after
   * JWT_EXPIRATION_SECONDS, whichever is sooner (legacyReissueLifetimeSeconds). See verifyLegacy for when this goes.
   */
  reissueLegacyToken(payload: JwtPayload): string {
    const { iat: _iat, exp: _exp, iss: _iss, aud: _aud, ...claims } = payload;
    return this.generateToken(claims, this.legacyReissueLifetimeSeconds(payload));
  }

  /**
   * Decode a JWT token without verification (for debugging)
   */
  decodeToken(token: string): JwtPayload | null {
    try {
      return jwt.decode(token) as JwtPayload;
    } catch (error) {
      logger.error('Error decoding JWT token:', error);
      return null;
    }
  }

  /**
   * Check if a token is expired without verification
   */
  isTokenExpired(token: string): boolean {
    try {
      const decoded = this.decodeToken(token);
      if (!decoded || !decoded.exp) {
        return true;
      }
      
      const now = Math.floor(Date.now() / 1000);
      return decoded.exp < now;
    } catch (error) {
      return true;
    }
  }
}

export const jwtService = new JwtService();

/** Boot-time check for processes that sign or verify session tokens (the API). */
export function assertJwtSecretConfigured(): void {
  const secret = config.jwt.secret;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET environment variable is required and must be at least 32 characters');
  }
  if (!tokenSignKey()) {
    throw new Error('TOKEN_SIGNING_KEY environment variable is required');
  }
}
