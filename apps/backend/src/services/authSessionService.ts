import { createHash, randomBytes } from 'crypto';
import type { Request } from 'express';
import type { CookieWriter } from '@/framework/api';
import type { CookieRequest } from '@/utils/publicUrls';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { runInRequestContext } from '@/database/tenant/context';
import {
  findLiveWorkspaceAccessRowsAcrossWorkspaces,
  findLiveWorkspaceLogin,
  findWorkspaceAccessRowsOutsideWorkspace,
  findWorkspaceLoginsOfSessions,
} from '@/bypassAcl/serviceLayerServices';
import {
  recordWorkspaceAccessTx,
  replaceActiveAuthSessionTx,
  revokeActiveAuthSessionsTx,
  revokeAuthSessionByIdTx,
  revokeWorkspaceAccessForOrgMemberTx,
  revokeAuthSessionsForOrgMemberTx,
  rotateAuthSessionTokenTx,
  type RevokedAuthSessions,
} from '@/bypassAcl/transactions/authSessionStore';
import { getEncryptionProvider, type TransitKeyLogin } from '@/services/encryption';
import type { JwtPayload } from '@/services/jwtService';
import { redisService } from '@/services/redisService';
import { YSweetHttpError, ysweetCloseSessions } from '@/utils/ysweetUtils';
import { logger as baseLogger } from '../utils/logger';

const logger = baseLogger.child({ module: 'AuthSessionService' });

/**
 * Logged-out session ids, kept for one access-token lifetime: a JWT minted before
 * logout carries the sid and stays verifiable until it expires.
 */
const REVOKED_SESSION_KEY_PREFIX = 'auth:revoked-sid:';
/** How soon a mark that Redis did not take is written again. */
const REVOKED_MARK_RETRY_MS = 30_000;
/** Tries of the logout revoke, and the wait before each retry (ms). */
const LOGOUT_REVOKE_ATTEMPTS = 3;
const LOGOUT_REVOKE_BACKOFF_MS = 200;

/** `run`, tried again after a short wait when it throws; the last error is thrown. */
async function withRetries<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= LOGOUT_REVOKE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, LOGOUT_REVOKE_BACKOFF_MS * attempt));
    }
  }
}

/** Persistent per-client device key header (replaces x-client-session-id). */
export const DEVICE_KEY_HEADER = 'x-device-id';

/** Org-scoped refresh token cookie. */
export const AUTH_SESSION_COOKIE = 'xs';

/**
 * The only request the browser attaches `xs` to. Every other call carries just the
 * workspace JWT cookie; on 401 the client hits this path and retries.
 */
export const AUTH_SESSION_COOKIE_PATH = '/api/auth/refresh-session';

/** Stored as plain strings in auth_sessions / auth_session_workspace_access (values are load-bearing: the partial unique index filters on 'ACTIVE'). */
export enum AuthSessionStatus {
  ACTIVE = 'ACTIVE',
  REVOKED = 'REVOKED',
}

export const AuthSessionRevokeReason = {
  /** A newer login (or refresh recovery after expiry) replaced the device's session. */
  SUPERSEDED: 'superseded',
  LOGOUT: 'logout',
  ADMIN_REMOVED: 'admin_removed',
  PASSWORD_CHANGED: 'password_changed',
  PASSWORD_RESET: 'password_reset',
  ACCOUNT_DEACTIVATED: 'account_deactivated',
  TEST_CLEANUP: 'test_cleanup',
  /** SDK SSO: a rotated refresh token was presented again after its grace window. */
  REFRESH_TOKEN_REUSED: 'refresh_token_reused',
  /** Refresh denied: the member is no longer an active user of the workspace being refreshed. */
  WORKSPACE_ACCESS_LOST: 'workspace_access_lost',
} as const;

export type AuthSessionRevokeReason = (typeof AuthSessionRevokeReason)[keyof typeof AuthSessionRevokeReason];

export type DevicePlatform = 'web' | 'electron' | 'android' | 'ios' | 'sdk';

const MAX_DEVICE_KEY_LENGTH = 128;

export interface AuthSessionIdentity {
  orgMemberId: string;
  /** Resolved from org_members when omitted. */
  orgId?: string;
  /** Workspace the user landed in; stamped on the auth session's access table. */
  workspaceId: string;
}

/** Transit key owners: workspace logins (the JWT `wsa`). */
export interface TransitKeyOwnerIds {
  workspaceAccessIds: string[];
}

/**
 * What a login flow needs from the auth session it just created: the JWT `sid` claim, the
 * landing workspace's access row, and the cap on JWT lifetime.
 */
export interface IssuedAuthSession {
  sessionId: string;
  /** auth_session_workspace_access.id of the landing workspace. */
  workspaceAccessId: string;
  refreshTokenExpiry: Date;
}

/** An active, unexpired auth session matched from the presented `xs` cookie, with the org member it belongs to. */
export interface RefreshableAuthSession {
  id: string;
  orgMemberId: string;
  orgId: string;
  deviceKey: string;
  platform: string;
  refreshTokenExpiry: Date;
  orgMember: {
    memberId: string;
    email: string;
    role: string;
    leftAt: Date | null;
  };
}

export interface ExternalAuthSessionInput {
  orgMemberId: string;
  orgId: string;
  /** Unique per external session (e.g. `sdk-<deviceCodeHash>`); the ACTIVE partial unique index is on (orgMemberId, deviceKey). */
  deviceKey: string;
  platform: DevicePlatform;
  /** Already-hashed value the caller will present on refresh; stored as-is. */
  refreshTokenHash: string;
  refreshTokenExpiry: Date;
  deviceInfo?: Record<string, unknown>;
  workspaceId: string;
}

/** Login without the x-device-id header: no auth session can be keyed, so the login is rejected (400 by the controller). */
export class MissingDeviceKeyError extends Error {
  readonly code = 'DEVICE_ID_REQUIRED';
  constructor() {
    super(`Login requires the ${DEVICE_KEY_HEADER} header`);
    this.name = 'MissingDeviceKeyError';
  }
}

/** Sanitized device key from the request, or undefined when the client sent none. */
export const getDeviceKey = (req: CookieRequest): string | undefined => deviceKeyFromHeaders(req.headers);

/** The same, from a header set (typed routes get the headers, never the request). */
export const deviceKeyFromHeaders = (headers: CookieRequest['headers']): string | undefined => {
  const raw = headers[DEVICE_KEY_HEADER];
  const deviceKey = typeof raw === 'string' ? raw.trim() : undefined;
  if (!deviceKey || deviceKey.length > MAX_DEVICE_KEY_LENGTH) return undefined;
  return deviceKey;
};

/** Device platform from the x-platform header, falling back to the user agent. */
export const resolveDevicePlatform = (req: CookieRequest): DevicePlatform => {
  const platformHeader = ((req.headers['x-platform'] as string) || '').toLowerCase();
  const userAgent = (req.headers['user-agent'] || '').toLowerCase();

  if (platformHeader === 'electron' || userAgent.includes('electron')) return 'electron';
  if (platformHeader === 'native' || platformHeader === 'mobile') {
    // The native mTLS clients send no custom user agent: Android's default is
    // okhttp, iOS's is CFNetwork/Darwin.
    return userAgent.includes('android') || userAgent.includes('okhttp') ? 'android' : 'ios';
  }
  return 'web';
};

const buildDeviceInfo = (req: CookieRequest): string =>
  JSON.stringify({
    appVersion: req.headers['x-app-version'],
    userAgent: req.headers['user-agent'],
    acceptLanguage: req.headers['accept-language'],
  });

/** Raw token travels in the `xs` cookie; only its sha256 digest is persisted. */
export const hashRefreshToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const hashToken = hashRefreshToken;

/** Raw `xs` cookie value as presented by the client, or undefined. */
export const getPresentedRefreshToken = (req: CookieRequest): string | undefined => {
  const raw = req.cookies?.[AUTH_SESSION_COOKIE];
  return typeof raw === 'string' && raw ? raw : undefined;
};

const mintToken = (): { token: string; tokenHash: string } => {
  const token = randomBytes(32).toString('hex');
  return { token, tokenHash: hashToken(token) };
};

/**
 * Cookie flags for the device-bound cookie (`xs`). Native mobile cookies follow the
 * existing mobile-exchange convention (sameSite none + secure); everything else matches the
 * login-workspace cookies.
 */
export const deviceCookieOptions = (req: CookieRequest) => {
  const platform = resolveDevicePlatform(req);
  const isMobileNative = platform === 'android' || platform === 'ios';
  return {
    httpOnly: true,
    secure: config.env === 'production' || isMobileNative,
    sameSite: isMobileNative ? ('none' as const) : ('strict' as const),
  };
};

/** The user a verified token names. */
type SessionOwner = Pick<JwtPayload, 'sub' | 'workspaceId' | 'memberId'>;

export class AuthSessionService {
  // Path-scoped so the refresh token never travels on ordinary API calls.
  private authSessionCookieOptions(req: CookieRequest) {
    return { ...deviceCookieOptions(req), path: AUTH_SESSION_COOKIE_PATH };
  }

  /** Clear the `xs` cookie with the same options it was set with. */
  clearAuthSessionCookie(req: CookieRequest, res: CookieWriter): void {
    res.clearCookie(AUTH_SESSION_COOKIE, this.authSessionCookieOptions(req));
  }

  private setAuthSessionCookie(req: CookieRequest, res: CookieWriter, token: string, refreshTokenExpiry: Date): void {
    res.cookie(AUTH_SESSION_COOKIE, token, {
      ...this.authSessionCookieOptions(req),
      maxAge: refreshTokenExpiry.getTime() - Date.now(),
    });
  }

  private async resolveOrgId(identity: AuthSessionIdentity): Promise<string | undefined> {
    if (identity.orgId) return identity.orgId;
    const orgMember = await db.orgMember.findUnique({
      where: { memberId: identity.orgMemberId },
      select: { orgId: true },
    });
    return orgMember?.orgId;
  }

  /**
   * Login: always mint a fresh auth session for the device (previous active row revoked)
   * and hand the raw token to the client via the `xs` cookie. The session is the login's
   * refresh credential, so failure here fails the login: throws MissingDeviceKeyError
   * without x-device-id, and rethrows storage errors.
   */
  async issueOnLogin(req: CookieRequest, res: CookieWriter, identity: AuthSessionIdentity): Promise<IssuedAuthSession> {
    const deviceKey = getDeviceKey(req);
    if (!deviceKey) {
      logger.warn('[AUTH-SESSION] Login request without x-device-id header - rejecting', {
        orgMemberId: identity.orgMemberId,
        platform: resolveDevicePlatform(req),
        path: req.path,
      });
      throw new MissingDeviceKeyError();
    }

    const orgId = await this.resolveOrgId(identity);
    if (!orgId) {
      throw new Error(`Cannot issue auth session: org member ${identity.orgMemberId} has no org`);
    }

    const { token, tokenHash } = mintToken();
    const refreshTokenExpiry = new Date(Date.now() + config.session.expiryDays * 24 * 60 * 60 * 1000);
    const platform = resolveDevicePlatform(req);

    const { session, workspaceAccessId, superseded } = await replaceActiveAuthSessionTx({
      orgMemberId: identity.orgMemberId,
      orgId,
      deviceKey,
      refreshToken: tokenHash,
      status: AuthSessionStatus.ACTIVE,
      platform,
      refreshTokenExpiry,
      deviceInfo: buildDeviceInfo(req),
      workspaceId: identity.workspaceId,
    });
    await this.deleteTransitKeys(superseded);

    this.setAuthSessionCookie(req, res, token, refreshTokenExpiry);
    logger.info('[AUTH-SESSION] Issued auth session on login', {
      authSessionId: session.id,
      orgId,
      orgMemberId: identity.orgMemberId,
      deviceKey,
      platform,
    });
    return { sessionId: session.id, workspaceAccessId, refreshTokenExpiry };
  }

  /**
   * Refresh: resolve the presented `xs` cookie to its active, unexpired auth session and
   * the org member who owns it. Null when the cookie is missing, unknown, revoked, expired,
   * or the member has left the org — the caller answers 401 and the client re-logs in.
   */
  async validateRefresh(req: CookieRequest): Promise<RefreshableAuthSession | null> {
    const presented = getPresentedRefreshToken(req);
    if (!presented) return null;

    const session = await db.authSession.findFirst({
      where: {
        refreshToken: hashToken(presented),
        status: AuthSessionStatus.ACTIVE,
        refreshTokenExpiry: { gt: new Date() },
      },
      select: { id: true, orgMemberId: true, orgId: true, deviceKey: true, platform: true, refreshTokenExpiry: true },
    });
    if (!session) return null;

    const orgMember = await db.orgMember.findUnique({
      where: { memberId: session.orgMemberId },
      select: { memberId: true, email: true, role: true, leftAt: true },
    });
    if (!orgMember || orgMember.leftAt) {
      logger.warn('[AUTH-SESSION] Refresh rejected: org member missing or left', {
        authSessionId: session.id,
        orgMemberId: session.orgMemberId,
      });
      return null;
    }

    return { ...session, orgMember };
  }

  /** The auth session row by id, or null. */
  findById(id: string) {
    return db.authSession.findUnique({ where: { id } });
  }

  /**
   * An ACTIVE, unexpired session by id (the JWT `sid`), scoped to its org member. For routes
   * that already authenticated the caller and need the session's expiry (switch/create workspace).
   */
  findActiveById(id: string, orgMemberId: string) {
    return db.authSession.findFirst({
      where: { id, orgMemberId, status: AuthSessionStatus.ACTIVE, refreshTokenExpiry: { gt: new Date() } },
      select: { id: true, orgMemberId: true, refreshTokenExpiry: true },
    });
  }

  /** findActiveById as `owner` (from a verified token), where no request user is set. Throws when the database can't answer. */
  findActiveAsOwner(id: string, owner: SessionOwner) {
    const { sub, workspaceId, memberId } = owner;
    const asOwner = { user: { id: sub, workspaceId, memberId } } as unknown as Request;
    return runInRequestContext(asOwner, async () => await this.findActiveById(id, memberId));
  }

  /** Active access row of the workspace this session most recently entered (login landing or latest switch), or null. */
  lastWorkspaceAccess(authSessionId: string): Promise<{ id: string; workspaceId: string } | null> {
    return db.authSessionWorkspaceAccess.findFirst({
      where: { authSessionId, status: AuthSessionStatus.ACTIVE },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, workspaceId: true },
    });
  }

  /** Whether this session has entered `workspaceId` (an ACTIVE access row from login, switch or create). */
  async hasWorkspaceAccess(authSessionId: string, workspaceId: string): Promise<boolean> {
    const access = await db.authSessionWorkspaceAccess.findFirst({
      where: { authSessionId, workspaceId, status: AuthSessionStatus.ACTIVE },
      select: { workspaceId: true },
    });
    return access !== null;
  }

  /**
   * Of these auth sessions, the ones that have entered `workspaceId` on their device (an
   * active access row: login landing, switch, refresh or workspace creation), each with that
   * row's id: its workspace login. Revoked sessions have no rows, so they are never in the result.
   */
  async workspaceLogins(authSessionIds: string[], workspaceId: string): Promise<Map<string, string>> {
    const ids = [...new Set(authSessionIds)];
    if (ids.length === 0) return new Map();
    const rows = await findWorkspaceLoginsOfSessions(ids, workspaceId);
    return new Map(rows.map(row => [row.authSessionId, row.id]));
  }

  /**
   * Whether `workspaceAccessId` is a live workspace login of `workspaceId`: an active access row
   * of that workspace, on an auth session that is active and not expired.
   */
  async isLiveWorkspaceLogin(workspaceAccessId: string, workspaceId: string): Promise<boolean> {
    const liveSession = { status: AuthSessionStatus.ACTIVE, refreshTokenExpiry: { gt: new Date() } };
    return (await findLiveWorkspaceLogin(workspaceAccessId, workspaceId, liveSession)) !== null;
  }

  /**
   * Stamp a workspace on a known session (refresh/switch/create, before minting its JWT) and
   * return the access row id. Null when the session was revoked (deleted): it can no longer
   * enter any workspace. Throws on storage errors.
   */
  async recordWorkspaceAccess(authSessionId: string, workspaceId: string): Promise<string | null> {
    const access = await recordWorkspaceAccessTx(authSessionId, workspaceId, AuthSessionStatus.ACTIVE);
    if (!access) {
      logger.warn('[AUTH-SESSION] Auth session is gone - not recording workspace access', { authSessionId, workspaceId });
      return null;
    }
    return access.id;
  }

  /**
   * Of these workspace logins, the ones that are no longer live: deleted (revoked), expired, or one whose person
   * is gone (the user of that workspace deactivated or left, the org member left). The encryption service asks
   * before using a key it has not checked lately, and before deleting registered transit keys (it deletes only
   * these, so a forged delete cannot drop a live login's key). Every id not returned is live.
   * With `workspaceId`, an id whose row is of another workspace is never returned (a row deleted on revoke
   * names no workspace, so it is still returned).
   */
  async deadTransitKeyOwners(ids: TransitKeyOwnerIds, workspaceId?: string): Promise<TransitKeyOwnerIds> {
    const workspaceAccessIds = [...new Set(ids.workspaceAccessIds)];
    const liveSession = { status: AuthSessionStatus.ACTIVE, refreshTokenExpiry: { gt: new Date() } };
    const [liveRows, elsewhereRows] = await Promise.all([
      findLiveWorkspaceAccessRowsAcrossWorkspaces(workspaceAccessIds, liveSession),
      workspaceId ? findWorkspaceAccessRowsOutsideWorkspace(workspaceAccessIds, workspaceId) : Promise.resolve([]),
    ]);
    const keep = new Set([...liveRows, ...elsewhereRows].map(row => row.id));
    return { workspaceAccessIds: workspaceAccessIds.filter(id => !keep.has(id)) };
  }

  /** Sign an org member out of every device (password change/reset, deactivation). Returns the revoked count. */
  async revokeAllForOrgMember(orgMemberId: string, reason: AuthSessionRevokeReason): Promise<number> {
    const revoked = await revokeAuthSessionsForOrgMemberTx(orgMemberId, AuthSessionStatus.ACTIVE);
    await this.markSessionsRevoked(revoked.sessionIds);
    await this.deleteTransitKeys(revoked);
    logger.info('[AUTH-SESSION] Revoked all auth sessions for org member', { orgMemberId, reason, revoked: revoked.sessionIds.length });
    return revoked.sessionIds.length;
  }

  /**
   * End an org member's logins to one workspace (a workspace deactivation): their workspace access rows, the
   * transit keys registered under them, and the open canvas sockets of those sessions (they outlive the JWT
   * check; a canvas of another workspace reconnects with a fresh token). The sessions stay for the member's
   * other workspaces. Returns the number of logins ended.
   */
  async revokeWorkspaceForOrgMember(orgMemberId: string, workspaceId: string, reason: AuthSessionRevokeReason): Promise<number> {
    const revoked = await revokeWorkspaceAccessForOrgMemberTx(orgMemberId, workspaceId);
    await this.deleteTransitKeys(revoked);
    this.closeCanvasSockets(revoked.enteredSessionIds);
    logger.info('[AUTH-SESSION] Ended an org member\'s workspace logins', { orgMemberId, workspaceId, reason, ended: revoked.logins.length });
    return revoked.logins.length;
  }

  /** Revoke one auth session by id. Returns true when a row was revoked. */
  async revokeById(id: string, reason: AuthSessionRevokeReason): Promise<boolean> {
    const revoked = await revokeAuthSessionByIdTx(id, AuthSessionStatus.ACTIVE);
    await this.markSessionsRevoked(revoked.sessionIds);
    await this.deleteTransitKeys(revoked);
    logger.info('[AUTH-SESSION] Revoked auth session by id', { authSessionId: id, reason, revoked: revoked.sessionIds.length });
    return revoked.sessionIds.length > 0;
  }

  /**
   * Create an auth session for a non-browser client (SDK SSO) that manages its own
   * refresh token: no cookie is set and the caller supplies the stored hash.
   */
  async createExternalSession(input: ExternalAuthSessionInput): Promise<IssuedAuthSession> {
    const { session, workspaceAccessId, superseded } = await replaceActiveAuthSessionTx({
      orgMemberId: input.orgMemberId,
      orgId: input.orgId,
      deviceKey: input.deviceKey,
      refreshToken: input.refreshTokenHash,
      status: AuthSessionStatus.ACTIVE,
      platform: input.platform,
      refreshTokenExpiry: input.refreshTokenExpiry,
      deviceInfo: JSON.stringify(input.deviceInfo ?? {}),
      workspaceId: input.workspaceId,
    });
    await this.deleteTransitKeys(superseded);
    logger.info('[AUTH-SESSION] Created external auth session', {
      authSessionId: session.id,
      orgMemberId: input.orgMemberId,
      platform: input.platform,
      deviceKey: input.deviceKey,
    });
    return { sessionId: session.id, workspaceAccessId, refreshTokenExpiry: input.refreshTokenExpiry };
  }

  /**
   * Compare-and-set the stored refresh-token hash of an active session (SDK SSO rotation).
   * False when the session is no longer active or another refresh rotated it first.
   */
  async rotateTokenHash(id: string, currentHash: string, nextHash: string): Promise<boolean> {
    const rotated = await rotateAuthSessionTokenTx(id, currentHash, nextHash, AuthSessionStatus.ACTIVE);
    return rotated > 0;
  }

  /**
   * Logout: revoke this device's active auth session (matched by the JWT's sid and/or
   * orgMemberId + device key; `xs` itself is not sent here) with their workspace access rows,
   * and clear the xs cookie. Never throws. False when the session row could not be revoked
   * (after LOGOUT_REVOKE_ATTEMPTS tries): its refresh token still works, so the caller must not
   * report the logout as done.
   */
  async revokeOnLogout(req: CookieRequest, res: CookieWriter, identity: { orgMemberId?: string; sessionId?: string }): Promise<boolean> {
    const presented = getPresentedRefreshToken(req);
    const deviceKey = getDeviceKey(req);
    const revokedIds: string[] = [];
    const revokedLogins: TransitKeyLogin[] = [];
    let ended = false;
    try {
      const revoked = await withRetries(() =>
        revokeActiveAuthSessionsTx({
          id: identity.sessionId,
          refreshToken: typeof presented === 'string' && presented ? hashToken(presented) : undefined,
          orgMemberId: identity.orgMemberId,
          deviceKey,
          activeStatus: AuthSessionStatus.ACTIVE,
        }),
      );
      ended = true;
      revokedIds.push(...revoked.sessionIds);
      revokedLogins.push(...revoked.logins);
      logger.info('[AUTH-SESSION] Revoked auth session(s) on logout', {
        revoked: revoked.sessionIds.length,
        orgMemberId: identity.orgMemberId,
        sessionId: identity.sessionId,
        deviceKey,
        hadCookie: !!presented,
      });
    } catch (error) {
      logger.error('[AUTH-SESSION] Failed to revoke auth session on logout', {
        orgMemberId: identity.orgMemberId,
        deviceKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // A row still active is left as it is: its access token, unmarked, lets the sign-out the caller is asked to
    // retry name it by its sid and end it.
    if (!ended) return false;
    if (identity.sessionId && !revokedIds.includes(identity.sessionId)) {
      revokedIds.push(identity.sessionId);
    }
    await this.markSessionsRevoked(revokedIds);
    await this.deleteTransitKeys({ sessionIds: revokedIds, logins: revokedLogins });
    this.clearAuthSessionCookie(req, res);
    return true;
  }

  /**
   * Forget the transit keys the clients of revoked sessions registered under their workspace
   * logins or under the session itself. Never throws: the sessions are already revoked.
   */
  private async deleteTransitKeys(revoked: RevokedAuthSessions): Promise<void> {
    if (revoked.logins.length === 0) return;
    try {
      await getEncryptionProvider().deleteTransitClientKeys({ logins: revoked.logins });
    } catch (error) {
      logger.error('[AUTH-SESSION] Failed to delete transit keys of revoked sessions', {
        workspaceAccessIds: revoked.logins.map(login => login.workspaceAccessId),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Deny access JWTs carrying these sids until the longest-lived one has expired. Never throws. */
  private async markSessionsRevoked(sessionIds: string[]): Promise<void> {
    await Promise.all(sessionIds.map(sessionId => this.markSessionRevoked(sessionId)));
    this.closeAppSockets(sessionIds);
    this.closeCanvasSockets(sessionIds);
  }

  /**
   * Open app sockets also outlive the JWT check: every pod closes its sockets of these sessions.
   * Called after the revoked keys are set, so a socket reconnecting meanwhile is refused at the
   * handshake. Never throws.
   */
  private closeAppSockets(sessionIds: string[]): void {
    if (sessionIds.length === 0) return;
    redisService.publishAuthSessionsRevoked(sessionIds).catch(error => {
      logger.error('[AUTH-SESSION] Failed to publish revoked sessions to websocket pods', {
        sessionIds,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /** Open canvas sockets outlive the JWT check, so y-sweet closes those of these sessions. Never throws. */
  private closeCanvasSockets(sessionIds: string[]): void {
    if (sessionIds.length === 0) return;
    // 404: a y-sweet without close-sessions (older image).
    ysweetCloseSessions(sessionIds).catch(error => {
      const level = error instanceof YSweetHttpError && error.status === 404 ? 'debug' : 'error';
      logger[level]('[AUTH-SESSION] Failed to close canvas sockets of revoked sessions', {
        sessionIds,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /**
   * Resolves after the first try. When Redis fails, tries again in the background until `until` (ms),
   * when the session's last access JWT has expired: without the mark it would work once Redis is back.
   */
  private async markSessionRevoked(
    sessionId: string,
    until = Date.now() + config.jwt.expirationSeconds * 1000,
  ): Promise<void> {
    const ttlSeconds = Math.ceil((until - Date.now()) / 1000);
    if (ttlSeconds <= 0) return;
    try {
      await redisService.set(`${REVOKED_SESSION_KEY_PREFIX}${sessionId}`, '1', ttlSeconds);
    } catch (error) {
      logger.error('[AUTH-SESSION] Failed to mark auth session revoked; trying again', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      setTimeout(() => void this.markSessionRevoked(sessionId, until), REVOKED_MARK_RETRY_MS).unref();
    }
  }

  /**
   * True when the sid was logged out within the last access-token lifetime. When Redis fails, asks
   * the database whether `owner` (from the verified token) still has the session, as that user: no
   * request user is set yet. Fails open only when both fail.
   */
  async isSessionRevoked(sessionId: string, owner: SessionOwner): Promise<boolean> {
    try {
      return (await redisService.get(`${REVOKED_SESSION_KEY_PREFIX}${sessionId}`)) !== null;
    } catch (error) {
      logger.error('[AUTH-SESSION] Failed to read revoked auth session; checking the database', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return this.findActiveAsOwner(sessionId, owner).then(
        session => session === null,
        dbError => {
          logger.error('[AUTH-SESSION] Failed to check the auth session in the database; letting the request through', {
            sessionId,
            error: dbError instanceof Error ? dbError.message : String(dbError),
          });
          return false;
        },
      );
    }
  }
}

export const authSessionService = new AuthSessionService();
