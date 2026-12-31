/**
 * Access-token minting on top of an auth session.
 *
 * Every login, workspace switch and refresh mints the JWT the same way: claims from the
 * workspace user, `sid` from the auth session, `wsa` from its access row for the workspace,
 * lifetime capped by the session's expiry.
 * The cookie writers live here too so the nine inline copies in the auth controllers
 * collapse to one: `xyne_ws_<workspaceId>_token` (the JWT, maxAge = its lifetime) and
 * `xyne_last_workspace` (which workspace `/auth/refresh-session` re-mints for).
 * Beside the JWT goes the session's Claw session token (auth/core/tokens/clawSessionToken.ts), in
 * `xyne_claw_<workspaceId>_token`, set for claw-auth's path only.
 */

import type { CookieWriter } from '@/framework/api';
import type { CookieRequest } from '@/utils/publicUrls';
import { config } from '@/config/env';
import { jwtService, type JwtPayload } from '@/auth/core/tokens/jwtService';
import { resolveDevicePlatform } from '@/auth/core/sessions/authSessionService';
import { CLAW_SESSION_HEADER, mintClawSessionToken } from '@/auth/core/tokens/clawSessionToken';

/** The workspace user the token is for (a `users` row) and its org member. */
export interface AccessTokenSubject {
  id: string;
  email: string;
  name: string;
  picture?: string | null;
  workspaceId: string;
  orgMemberId: string;
}

export interface MintAccessTokenInput {
  user: AccessTokenSubject;
  /** auth_sessions.id → JWT `sid` claim. */
  sessionId: string;
  /** auth_session_workspace_access.id of (session, user.workspaceId) → JWT `wsa` claim. */
  workspaceAccessId: string;
  /** auth_sessions.refreshTokenExpiry: the JWT never outlives the session. */
  refreshTokenExpiry: Date;
}

export interface MintedAccessToken {
  token: string;
  /** Seconds the token (and its cookie) lives: min(JWT_EXPIRATION_SECONDS, time left on the session). */
  lifetimeSeconds: number;
  /** Epoch ms the token expires; returned to the dashboard so it can refresh shortly before. */
  expiresAt: number;
  /** The Claw session token for the same session and lifetime; undefined when Spaces can't sign one. */
  clawToken?: string | undefined;
}

/**
 * Pending OAuth identity between the provider callback and /auth/login-workspace (10 min,
 * httpOnly): a signed JWT holding the profile + the Redis key of the provider tokens.
 * Not an access token — nothing authenticates with it.
 */
export const PENDING_AUTH_COOKIE = 'xyne_pending_auth';

export const WORKSPACE_TOKEN_COOKIE_PREFIX = 'xyne_ws_';
export const LAST_WORKSPACE_COOKIE = 'xyne_last_workspace';

export const workspaceTokenCookieName = (workspaceId: string): string => `${WORKSPACE_TOKEN_COOKIE_PREFIX}${workspaceId}_token`;

/** The Claw session token's cookie for a workspace, and the only path it is sent on: claw-auth's API. */
export const CLAW_TOKEN_COOKIE_PATH = '/claw/api';
export const clawTokenCookieName = (workspaceId: string): string => `xyne_claw_${workspaceId}_token`;

/**
 * The paths a browser sends the JWT cookie on: the backend and sync, never claw-auth's /claw/api.
 * A new top-level path that needs the login goes in this list; anything under these already has it.
 * scripts/validate-api-contracts.mjs checks the backend's own paths against it.
 * The mobile app reads its cookie jar by origin, so its cookie sits on "/". So does that of the
 * dashboard inside the app: the two share a jar, and iOS reads it back by name, whatever the path.
 */
const BROWSER_TOKEN_COOKIE_PATHS = ['/api', '/zero'];
const NATIVE_TOKEN_COOKIE_PATHS = ['/'];

/** The dashboard inside the mobile app (applicationNameForUserAgent in DashboardWebViewLayer.tsx). */
const MOBILE_WEB_VIEW_AGENT = /lotusWebEngine/i;

const tokenCookiePaths = (req: CookieRequest): string[] => {
  if (MOBILE_WEB_VIEW_AGENT.test(req.headers['user-agent'] ?? '')) return NATIVE_TOKEN_COOKIE_PATHS;
  const platform = resolveDevicePlatform(req);
  return platform === 'android' || platform === 'ios' ? NATIVE_TOKEN_COOKIE_PATHS : BROWSER_TOKEN_COOKIE_PATHS;
};

/**
 * Per-flow deviations from the default strict/secure-in-prod cookie: the OAuth callback
 * redirect lands cross-site from the provider (`lax`), native mobile needs `none`.
 */
export interface AccessCookieOverrides {
  sameSite?: 'strict' | 'lax' | 'none';
  secure?: boolean;
}

const accessCookieOptions = (overrides?: AccessCookieOverrides) => ({
  httpOnly: true,
  secure: overrides?.secure ?? config.env === 'production',
  sameSite: overrides?.sameSite ?? ('strict' as const),
  path: '/',
});

export function mintAccessToken({ user, sessionId, workspaceAccessId, refreshTokenExpiry }: MintAccessTokenInput): MintedAccessToken {
  const lifetimeSeconds = jwtService.getAccessTokenLifetimeSeconds(refreshTokenExpiry);
  const token = jwtService.generateToken(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      picture: user.picture ?? undefined,
      workspaceId: user.workspaceId,
      memberId: user.orgMemberId,
      sid: sessionId,
      wsa: workspaceAccessId,
    },
    lifetimeSeconds,
  );
  const clawToken = mintClawSessionToken(
    { sub: user.id, workspaceId: user.workspaceId, memberId: user.orgMemberId, sid: sessionId, wsa: workspaceAccessId },
    lifetimeSeconds,
  );
  return { token, lifetimeSeconds, expiresAt: Date.now() + lifetimeSeconds * 1000, clawToken };
}

/** Set only the JWT cookie for `workspaceId` (no Claw cookie, `xyne_last_workspace` left as it is). */
export function setWorkspaceTokenCookie(
  req: CookieRequest,
  res: CookieWriter,
  workspaceId: string,
  minted: Pick<MintedAccessToken, 'token' | 'lifetimeSeconds'>,
  overrides?: AccessCookieOverrides,
): void {
  const options = accessCookieOptions(overrides);
  for (const path of tokenCookiePaths(req)) {
    res.cookie(workspaceTokenCookieName(workspaceId), minted.token, {
      ...options,
      path,
      maxAge: minted.lifetimeSeconds * 1000,
    });
  }
}

/** Set the JWT cookie for `workspaceId` and point `xyne_last_workspace` at it. */
export function setAccessCookies(
  req: CookieRequest,
  res: CookieWriter,
  workspaceId: string,
  minted: MintedAccessToken,
  overrides?: AccessCookieOverrides,
): void {
  const options = accessCookieOptions(overrides);
  setWorkspaceTokenCookie(req, res, workspaceId, minted, overrides);
  if (minted.clawToken) {
    res.cookie(clawTokenCookieName(workspaceId), minted.clawToken, {
      ...options,
      path: CLAW_TOKEN_COOKIE_PATH,
      maxAge: minted.lifetimeSeconds * 1000,
    });
  }
  res.cookie(LAST_WORKSPACE_COOKIE, workspaceId, {
    ...options,
    maxAge: config.session.expiryDays * 24 * 60 * 60 * 1000,
  });
}

/**
 * Clear every workspace JWT cookie the request carries and the `xyne_last_workspace` pointer.
 * Used when a session ends server-side (logout, refresh denied) so the browser does not keep
 * presenting tokens that will only earn it more 401s/403s.
 */
export function clearAccessCookies(req: CookieRequest, res: CookieWriter): void {
  for (const cookieName of Object.keys(req.cookies ?? {})) {
    if (cookieName.startsWith(WORKSPACE_TOKEN_COOKIE_PREFIX) && cookieName.endsWith('_token')) {
      for (const path of tokenCookiePaths(req)) res.clearCookie(cookieName, { path });
      // The Claw cookie is not sent on the paths this runs on, so it is cleared by its workspace's name.
      const workspaceId = cookieName.slice(WORKSPACE_TOKEN_COOKIE_PREFIX.length, -'_token'.length);
      res.clearCookie(clawTokenCookieName(workspaceId), { path: CLAW_TOKEN_COOKIE_PATH });
    }
  }
  res.clearCookie(LAST_WORKSPACE_COOKIE, { path: '/' });
}

/** Mint and set in one go; returns the minted token for callers that also put it in the body. */
export function issueAccessCookies(
  req: CookieRequest,
  res: CookieWriter,
  input: MintAccessTokenInput,
  overrides?: AccessCookieOverrides,
): MintedAccessToken {
  const minted = mintAccessToken(input);
  setAccessCookies(req, res, input.user.workspaceId, minted, overrides);
  return minted;
}

export type WorkspaceJwtRead =
  | { status: 'valid'; workspaceId: string; payload: JwtPayload }
  | { status: 'expired' | 'invalid'; workspaceId: string }
  | { status: 'missing' };

/**
 * Read and verify the workspace JWT cookie of a request outside the auth middlewares (public
 * routes that want to know whether the caller is signed in). Workspace from `x-workspace-id`,
 * else `xyne_last_workspace`, else `workspaceId` when given. `expired` lets the caller answer
 * 401 so the client refreshes and retries.
 */
export function readWorkspaceJwt(req: CookieRequest, workspaceId?: string): WorkspaceJwtRead {
  const targetWorkspaceId =
    workspaceId ?? (req.headers['x-workspace-id'] as string | undefined) ?? req.cookies?.[LAST_WORKSPACE_COOKIE];
  if (typeof targetWorkspaceId !== 'string' || !targetWorkspaceId) return { status: 'missing' };

  const token = req.cookies?.[workspaceTokenCookieName(targetWorkspaceId)];
  if (typeof token !== 'string' || !token) return { status: 'missing' };

  try {
    return { status: 'valid', workspaceId: targetWorkspaceId, payload: jwtService.verifyToken(token) };
  } catch (error) {
    const expired = error instanceof Error && error.message === 'JWT token has expired';
    return { status: expired ? 'expired' : 'invalid', workspaceId: targetWorkspaceId };
  }
}

/** One cookie's value out of a `Cookie` header, as sent when its percent-escapes do not decode. */
function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

/**
 * `{ 'x-xyne-claw-session': <token> }` for a call the backend makes to claw-auth on a user's own
 * request: a Claw session token for the session whose JWT cookie the request carries, lasting as
 * long as that JWT has left. `{}` when the request has no live session JWT.
 */
export function clawSessionHeaderFor(headers: Record<string, string | string[] | undefined> | undefined): Record<string, string> {
  const cookie = headers?.cookie;
  if (typeof cookie !== 'string' || !cookie) return {};
  const asked = headers?.['x-workspace-id'];
  const workspaceId = (typeof asked === 'string' && asked) || cookieValue(cookie, LAST_WORKSPACE_COOKIE);
  const jwt = workspaceId ? cookieValue(cookie, workspaceTokenCookieName(workspaceId)) : undefined;
  return jwt && workspaceId ? clawSessionHeaderForToken(jwt, workspaceId) : {};
}

/**
 * `{ 'x-xyne-claw-session': <token> }` for the session JWT `jwt`, which must be a live session of
 * `workspaceId` with an auth session (`sid`) and a workspace login (`wsa`): a Claw session token
 * for it, lasting as long as the JWT has left. `{}` otherwise (an expired JWT, another workspace's,
 * or one approved without a refresh session, which has neither `sid` nor `wsa`).
 */
export function clawSessionHeaderForToken(jwt: string, workspaceId: string): Record<string, string> {
  try {
    const { sub, workspaceId: ws, memberId, sid, wsa, exp } = jwtService.verifyToken(jwt);
    const left = exp ? exp - Math.floor(Date.now() / 1000) : 0;
    if (!sub || !ws || !memberId || !sid || !wsa || ws !== workspaceId || left <= 0) return {};
    const token = mintClawSessionToken({ sub, workspaceId: ws, memberId, sid, wsa }, left);
    return token ? { [CLAW_SESSION_HEADER]: token } : {};
  } catch {
    return {};
  }
}
