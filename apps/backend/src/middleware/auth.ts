import { Request, Response, NextFunction, type RequestHandler } from 'express';
import { OrgRole, UserStatus, WorkspaceRole } from '@xyne/shared';
import { createHash } from 'crypto';
import { logger as baseLogger, loggerContext, type LogContext } from '@/utils/logger';
import { jwtService, type JwtPayload } from '../services/jwtService';
import { workspaceTokenCookieName, LAST_WORKSPACE_COOKIE, setWorkspaceTokenCookie } from '../services/accessTokenService';
import { authSessionService } from '../services/authSessionService';
import { bearerToken, isSessionJwt } from './bearerToken';
import { CLAW_SESSION_HEADER, clawSessionClaims } from '@/claw/sessionToken';
import { loadTokenUserAndOrgMemberData } from '@/bypassAcl/requestAuthServices';
import '../types/express';
import { config } from '@/config/env';
import {
  EMAIL_DOMAIN_NOT_ALLOWED_ERROR,
  EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE,
  isEmailDomainAllowed,
} from '@/services/emailDomainPolicy';
import { deviceCertificateMismatch } from './deviceCertificate';

const logger = baseLogger.child({ module: 'AuthMiddleware' });

/**
 * Why a request was rejected (401 body `code`). The dashboard decides from this whether to call
 * `GET /auth/refresh-session` and retry, or to go straight to the login page; the middleware
 * itself never refreshes.
 *
 * Refreshable (the session may still be alive, only the JWT is gone):
 * - TOKEN_MISSING — no JWT cookie. The cookie's maxAge equals the JWT lifetime, so a browser
 *   drops it at expiry; this is the usual form an expired token arrives in.
 * - TOKEN_EXPIRED — the JWT arrived but is past `exp` (clock skew, non-browser clients), or within
 *   EARLY_EXPIRY_SECONDS of it.
 *
 * Final (a refresh cannot help, the client should log out):
 * - TOKEN_INVALID — bad signature, malformed, or claims that do not match the request.
 * - SESSION_REVOKED — the auth session behind the token was logged out.
 * - USER_REMOVED — the user left or was deactivated in the workspace or organisation.
 * - EMAIL_DOMAIN_NOT_ALLOWED — the user's email domain is blocked by policy.
 * - CERTIFICATE_USER_MISMATCH (403) — the request's device certificate belongs to another user.
 * - CERTIFICATE_MISSING (403) — no readable device certificate came with the request.
 */
export type AuthFailureCode =
  | 'TOKEN_MISSING'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'SESSION_REVOKED'
  | 'USER_REMOVED'
  | 'EMAIL_DOMAIN_NOT_ALLOWED'
  | 'CERTIFICATE_USER_MISMATCH'
  | 'CERTIFICATE_MISSING';

/** Codes the client may answer with a `/auth/refresh-session` call; every other code is final. */
export const REFRESHABLE_AUTH_FAILURE_CODES: ReadonlySet<AuthFailureCode> = new Set<AuthFailureCode>([
  'TOKEN_MISSING',
  'TOKEN_EXPIRED',
]);

/**
 * RFC 6750 `WWW-Authenticate` challenge for a 401. The bearer vocabulary has no "expired" value:
 * a missing credential is a bare challenge, everything else is `invalid_token`.
 */
const wwwAuthenticateFor = (code: AuthFailureCode, message: string): string => {
  const description = message.replace(/["\\]/g, '');
  return code === 'TOKEN_MISSING'
    ? 'Bearer realm="xyne"'
    : `Bearer realm="xyne", error="invalid_token", error_description="${description}"`;
};

/** Classify a jwtService.verifyToken failure. */
export const classifyTokenError = (error: unknown): Exclude<AuthFailureCode, 'TOKEN_MISSING'> =>
  error instanceof Error && error.message === 'JWT token has expired' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID';

// Anchored: a query string that contains the path must not match.
const LOGOUT_PATH = /^\/api\/(?:v2\/)?auth\/logout(?:\?|$)/;

/**
 * A session JWT with this little left is refused as expired, so the client refreshes before the request starts:
 * the token is also sent to the services the request calls, which check its expiry themselves, and a request
 * admitted on its last seconds would be refused there halfway.
 */
const EARLY_EXPIRY_SECONDS = 60;

/**
 * Whether `payload` is within EARLY_EXPIRY_SECONDS of its expiry. Only for a token issued to live at least twice
 * that long: a shorter one (a session about to end) is used to its end.
 */
const expiresSoon = (payload: JwtPayload): boolean => {
  const { iat, exp } = payload;
  if (typeof iat !== 'number' || typeof exp !== 'number' || exp - iat < 2 * EARLY_EXPIRY_SECONDS) return false;
  return exp - Math.floor(Date.now() / 1000) <= EARLY_EXPIRY_SECONDS;
};

/** How long the access token made for a Claw session token's request lasts: that request. */
const INTERNAL_TOKEN_SECONDS = 60;

/** What a login must name for a user to be admitted: a session JWT's claims, or a Claw session token's. */
type SessionClaims = Pick<JwtPayload, 'sub' | 'workspaceId' | 'memberId' | 'sid' | 'wsa'> & { exp?: number };

export class AuthMiddleware {
  private reject(res: Response, code: AuthFailureCode, message: string, error = 'Authentication required'): void {
    res.setHeader('WWW-Authenticate', wwwAuthenticateFor(code, message));
    res.status(401).json({ error, code, message });
  }

  /**
   * The authentication for user routes. Reads the JWT from the `xyne_ws_<workspaceId>_token`
   * cookie (workspace from `x-workspace-id`, else `xyne_last_workspace`); an Authorization header
   * is never read. The user and org member are re-checked on every request.
   */
  authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    await this.authenticateSession(req, res, next, false);
  };

  /**
   * `authenticate`, also taking the session JWT from `Authorization: Bearer <token>`: for the
   * SDK API (`/api/sdk`), whose browser clients cannot send a cookie header. A Bearer that is a
   * session JWT is used instead of the cookie; its workspace is the token's own, and an
   * `x-workspace-id` that names another is refused. Any other Bearer is ignored, and the cookie
   * authenticates. Every other check is `authenticate`'s.
   */
  authenticateWithBearer = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    await this.authenticateSession(req, res, next, true);
  };

  private async authenticateSession(req: Request, res: Response, next: NextFunction, allowBearer: boolean): Promise<void> {
    const logPrefix = `[AUTH] [${req.method} ${req.path}]`;
    // Only a Bearer that is a session JWT stands in for the cookie. Anything else (an app's bot
    // token, a gateway's own token) is not the session: the cookie answers, as it did before
    // Bearer sessions. A session JWT that fails (expired, revoked) is refused as itself, never
    // swapped for the cookie, which may be another session.
    const header = allowBearer ? bearerToken(req) : undefined;
    const bearer = header && isSessionJwt(header) ? header : undefined;
    const workspaceHeader = req.headers['x-workspace-id'] as string | undefined;
    let workspaceId = bearer ? workspaceHeader : workspaceHeader || req.cookies?.[LAST_WORKSPACE_COOKIE];

    try {
      const token = bearer ?? (workspaceId ? req.cookies?.[workspaceTokenCookieName(workspaceId)] : undefined);
      if (typeof token !== 'string' || !token) {
        logger.info(`${logPrefix} No token`, { workspaceId });
        this.reject(res, 'TOKEN_MISSING', 'Session token is missing');
        return;
      }
      const tokenPreview = `${token.slice(0, 8)}...${token.slice(-6)}`;

      let payload: JwtPayload;
      try {
        payload = jwtService.verifyToken(token);
      } catch (err) {
        const code = classifyTokenError(err);
        logger.info(`${logPrefix} Token rejected: ${code}`, {
          tokenPreview,
          error: err instanceof Error ? err.message : String(err),
        });
        this.reject(res, code, code === 'TOKEN_EXPIRED' ? 'Token expired; refresh the session' : 'Token verification failed');
        return;
      }

      if (expiresSoon(payload)) {
        logger.info(`${logPrefix} Token rejected: TOKEN_EXPIRED (about to expire)`, { tokenPreview });
        this.reject(res, 'TOKEN_EXPIRED', 'Token expired; refresh the session');
        return;
      }

      // A Bearer carries its own workspace: one token, nothing to choose between.
      if (bearer && !workspaceId) workspaceId = payload.workspaceId;

      if (!payload.sub || !payload.workspaceId || !payload.memberId || payload.workspaceId !== workspaceId) {
        logger.warn(`${logPrefix} Token claims do not match the request`, {
          tokenPreview,
          tokenWorkspaceId: payload.workspaceId,
          workspaceId,
        });
        this.reject(res, 'TOKEN_INVALID', 'Token payload is invalid');
        return;
      }
      // A Bearer session is the SDK's, minted for an auth session of its own. One that names no
      // session (`sid`) could not be revoked, so it is refused.
      if (bearer && !payload.sid) {
        logger.warn(`${logPrefix} Bearer session names no auth session`, { tokenPreview });
        this.reject(res, 'TOKEN_INVALID', 'This session cannot be revoked; sign in again');
        return;
      }
      await this.admit(req, res, next, payload, this.reissueLegacy(req, res, payload, token, !!bearer));
    } catch (error) {
      logger.error(`${logPrefix} Authentication error`, {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });
      res.status(500).json({
        error: 'Authentication failed',
        message: 'Internal server error during authentication',
      });
    }
  }

  /**
   * `token` as it is, or, for an HS256 access token from before the switch to EdDSA, one signed with the
   * token key for the same claims, expiring when it does or after JWT_EXPIRATION_SECONDS, whichever is sooner:
   * the request goes on with it, and a cookie login gets it as its new token cookie (set as /auth/refresh-session sets it). A Bearer client keeps its
   * token until it refreshes. Remove once every HS256 access token has expired: an access token lives at
   * most JWT_EXPIRATION_SECONDS (jwtService.getAccessTokenLifetimeSeconds; default 15 minutes).
   */
  private reissueLegacy(req: Request, res: Response, payload: JwtPayload, token: string, bearer: boolean): string {
    if (!jwtService.isLegacyAccessToken(token)) return token;
    const reissued = jwtService.reissueLegacyToken(payload);
    if (!bearer) {
      const lifetimeSeconds = jwtService.legacyReissueLifetimeSeconds(payload);
      setWorkspaceTokenCookie(req, res, payload.workspaceId, { token: reissued, lifetimeSeconds });
    }
    return reissued;
  }

  /**
   * The login of a route claw-auth calls for a signed-in user: the Claw session token the user's
   * browser gave claw-auth (claw/sessionToken.ts), in `x-xyne-claw-session`. The route also runs
   * claw-auth's service assertion first (framework/api.ts), so the token is of use only to
   * claw-auth. The session, user and org member are re-checked as for `authenticate`.
   */
  authenticateClawSession = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const claims = clawSessionClaims(req.headers[CLAW_SESSION_HEADER]);
    if (typeof claims === 'string') {
      logger.info(`[AUTH] [${req.method} ${req.path}] Claw session token rejected: ${claims}`);
      this.reject(res, claims === 'expired' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID', 'Claw session token refused');
      return;
    }
    // As for the cookie: a request that names another workspace than its token's is refused.
    const asked = req.headers['x-workspace-id'];
    if (asked !== undefined && asked !== claims.workspaceId) {
      this.reject(res, 'TOKEN_INVALID', 'Token payload is invalid');
      return;
    }
    await this.admit(req, res, next, claims);
  };

  /**
   * `authenticate`, or `authenticateClawSession` when the request carries a Claw session token:
   * for the few user routes claw-auth also calls for the user (the spec's clawSessionRoutes).
   */
  authenticateSessionOrClaw = (clawService: RequestHandler): RequestHandler => (req, res, next) => {
    if (req.headers[CLAW_SESSION_HEADER] === undefined) {
      void this.authenticate(req, res, next);
      return;
    }
    clawService(req, res, (err?: unknown) => (err ? next(err) : void this.authenticateClawSession(req, res, next)));
  };

  /**
   * Admits the user `claims` name, when their session is live and they are still in the
   * workspace and the organisation. `token` is the session JWT the claims came from, when they
   * did (a Claw session token is not one).
   */
  private async admit(req: Request, res: Response, next: NextFunction, claims: SessionClaims, token?: string): Promise<void> {
    const logPrefix = `[AUTH] [${req.method} ${req.path}]`;
    const tokenPreview = token ? `${token.slice(0, 8)}...${token.slice(-6)}` : 'claw-session';
    const payload = claims;
    try {
      if (payload.sid && (await authSessionService.isSessionRevoked(payload.sid, payload))) {
        logger.warn(`${logPrefix} Token belongs to a logged-out session`, { tokenPreview, sid: payload.sid });
        this.reject(res, 'SESSION_REVOKED', 'Session has been logged out');
        return;
      }

      // The token is verified: scope the lookups to the workspace it was issued for.
      const [user, orgMember] = await loadTokenUserAndOrgMemberData(payload.sub, payload.workspaceId, payload.memberId);

      if (!user || !orgMember || user.workspaceId !== payload.workspaceId || user.orgMemberId !== payload.memberId) {
        logger.warn(`${logPrefix} Token valid, but user or org member not found`, { tokenPreview, tokenSub: payload.sub });
        this.reject(res, 'TOKEN_INVALID', 'User associated with this token no longer exists');
        return;
      }

      if (user.leftAt || user.status === UserStatus.INACTIVE) {
        logger.warn(`${logPrefix} User removed from or deactivated in workspace`, {
          userId: user.id,
          leftAt: user.leftAt,
          status: user.status,
        });
        this.reject(res, 'USER_REMOVED', 'You have been removed from this workspace', 'User removed from workspace');
        return;
      }

      if (orgMember.leftAt) {
        logger.warn(`${logPrefix} User removed from organization`, {
          userId: user.id,
          orgMemberLeftAt: orgMember.leftAt,
        });
        this.reject(res, 'USER_REMOVED', 'You have been removed from this organization', 'User removed from organization');
        return;
      }

      if (!isEmailDomainAllowed(user.email)) {
        logger.warn(`${logPrefix} Request rejected (reason=email_domain_not_allowed)`, { userId: user.id });
        this.reject(res, 'EMAIL_DOMAIN_NOT_ALLOWED', EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE, EMAIL_DOMAIN_NOT_ALLOWED_ERROR);
        return;
      }

      // Logout stays open: it is how the user leaves a session their device's certificate doesn't belong to.
      const mismatch = LOGOUT_PATH.test(req.originalUrl) ? null : deviceCertificateMismatch(req, user.email);
      if (mismatch?.missing) {
        logger.error(`${logPrefix} Request rejected (reason=certificate_missing)`, { userId: user.id });
        res.status(403).json({
          error: 'Certificate missing',
          code: 'CERTIFICATE_MISSING',
          message: 'No readable device certificate came with this request',
        });
        return;
      }
      if (mismatch) {
        logger.warn(`${logPrefix} Request rejected (reason=certificate_user_mismatch)`, {
          userId: user.id,
          certSerial: req.headers['x-xyne-client-cert-serial'],
        });
        res.status(403).json({
          error: 'Certificate not issued to this user',
          code: 'CERTIFICATE_USER_MISMATCH',
          message: 'This device certificate is not issued to the signed-in user',
          certificateEmail: mismatch.certificateEmail,
          userEmail: user.email,
        });
        return;
      }

      req.user = {
        id: user.id,
        googleId: user.providerUserId,
        email: user.email,
        name: user.name,
        displayName: user.displayName,
        workspaceId: payload.workspaceId,
        role: user.role,
        orgRole: orgMember.role,
        memberId: payload.memberId,
        authProvider: user.authProvider,
        sid: payload.sid,
        wsa: payload.wsa,
        tokenExpiresAt: payload.exp ? payload.exp * 1000 : undefined,
      };
      // The session's access token names its transit key to the encryption service. On a Claw
      // session token there is none, so one is made for this request only: an answer is then
      // encrypted for the user's browser as with their cookie, and claw-auth cannot read it.
      req.authToken =
        token ??
        jwtService.generateToken(
          { sub: user.id, email: user.email, name: user.name, workspaceId: payload.workspaceId, memberId: payload.memberId, sid: payload.sid, wsa: payload.wsa },
          INTERNAL_TOKEN_SECONDS,
        );

      this.setCohortCookie(req, res, user.id);

      const context: LogContext = { ...loggerContext.getStore() };
      loggerContext.run(context, () => {
        logger.info(`${logPrefix} Authenticated user: ${user.id}`, { tokenPreview });
        next();
      });
    } catch (error) {
      logger.error(`${logPrefix} Authentication error`, {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });
      res.status(500).json({
        error: 'Authentication failed',
        message: 'Internal server error during authentication',
      });
    }
  }

  private setCohortCookie(req: Request, res: Response, userId: string): void {
    const cohort = String(createHash('sha256').update(userId).digest().readUInt32BE(0) % 100);
    if (req.cookies?.u_cohort === cohort) return;
    res.cookie('u_cohort', cohort, {
      httpOnly: true,
      secure: config.env === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: config.session.expiryDays * 24 * 60 * 60 * 1000,
    });
    if (!req.cookies) req.cookies = {};
    req.cookies.u_cohort = cohort;
  }

  /**
   * Middleware to require admin role
   */
  requireAdmin = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: 'Authentication required',
        message: 'Please authenticate to access this resource',
      });
      return;
    }

    if (req.user.role !== 'admin') {
      res.status(403).json({
        error: 'Admin access required',
        message: 'This endpoint requires admin privileges',
      });
      return;
    }

    next();
  };

  /**
   * Middleware to require workspace or organization admin/owner access.
   */
  requireAdminOrOwner = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        error: 'Authentication required',
        message: 'Please authenticate to access this resource',
      });
      return;
    }

    const isPrivileged =
      req.user.orgRole === OrgRole.OWNER ||
      req.user.orgRole === OrgRole.ADMIN ||
      req.user.role === WorkspaceRole.OWNER ||
      req.user.role === WorkspaceRole.ADMIN;

    if (!isPrivileged) {
      res.status(403).json({
        error: 'Admin or owner access required',
        message: 'This endpoint requires administrator or owner privileges',
      });
      return;
    }

    next();
  };
}

export const authMiddleware = new AuthMiddleware();
