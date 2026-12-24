import { db as prisma } from '@/database/client';
import { authSessionService } from '@/services/authSessionService';
import { asSystem } from './base';

/**
 * The SDK's Xyne SSO device flow (services/sdkSsoService.ts) on its public routes, `/poll` and
 * `/refresh`: no request user exists yet, so there is no tenant context. Each lookup is keyed off
 * what the flow has already verified (an approved device code's user, a refresh token's session)
 * and runs as system, as `/auth/refresh-session` does (authServices.ts getRefreshTargetUserData).
 */

/** The user an approved device flow signed in, with the org their membership is in. */
export interface SdkSsoSignedInUser {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  workspaceId: string;
  orgMemberId: string;
  orgMember: { orgId: string } | null;
}

/** `/poll`: the user whose approval the device code carries, to start its refresh session. */
export function getSdkSsoSignedInUserData(userId: string): Promise<SdkSsoSignedInUser | null> {
  return asSystem(
    ['User', 'OrgMember'],
    'SDK SSO poll: the user an approved device code names; no ambient tenant context on a public auth route',
    async () =>
      await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, picture: true, workspaceId: true, orgMemberId: true, orgMember: { select: { orgId: true } } },
      }),
  );
}

/** The `users` row an SDK refresh re-mints a session for, with its membership's state. */
export interface SdkSsoRefreshUser {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  workspaceId: string;
  orgMemberId: string;
  status: string;
  leftAt: Date | null;
  orgMember: { leftAt: Date | null } | null;
}

/** `/refresh`: the member's user in the workspace the refresh token's session last used. */
export function getSdkSsoRefreshUserData(orgMemberId: string, workspaceId: string): Promise<SdkSsoRefreshUser | null> {
  return asSystem(
    ['User', 'OrgMember'],
    'SDK SSO refresh: workspace-user lookup keyed off the refresh token\'s verified session; no ambient tenant context on a public auth route',
    async () =>
      await prisma.user.findFirst({
        where: { orgMemberId, workspaceId },
        select: {
          id: true,
          email: true,
          name: true,
          picture: true,
          workspaceId: true,
          orgMemberId: true,
          status: true,
          leftAt: true,
          orgMember: { select: { leftAt: true } },
        },
      }),
  );
}

/** The auth session a refresh token renews, by the token's stored hash. */
export interface SdkSsoTokenSession {
  id: string;
  orgMemberId: string;
  status: string;
  refreshTokenExpiry: Date;
  deviceInfo: string | null;
}

/** `/refresh` and `/logout`: the session of a refresh token. The token is the credential, so no tenant is known yet. */
export function getSdkSsoTokenSessionData(storedRefreshToken: string): Promise<SdkSsoTokenSession | null> {
  return asSystem(
    ['AuthSession'],
    'SDK SSO refresh: the session keyed by its secret refresh token; no ambient tenant context on a public auth route',
    async () =>
      await prisma.authSession.findUnique({
        where: { refreshToken: storedRefreshToken },
        select: { id: true, orgMemberId: true, status: true, refreshTokenExpiry: true, deviceInfo: true },
      }),
  );
}

/** Whether the sign-in behind an open socket still stands. One that names no session cannot be ended before it expires. */
export function isLoginLive({ wsa, workspaceId }: { wsa?: string; workspaceId: string }): Promise<boolean> {
  if (!wsa) return Promise.resolve(true);
  return asSystem(
    ['AuthSessionWorkspaceAccess', 'AuthSession'],
    'Open socket: whether the verified session it was opened with is still active; a timer has no ambient tenant context',
    async () => await authSessionService.isLiveWorkspaceLogin(wsa, workspaceId),
  );
}

/** `/refresh`: the workspace the refresh token's session last used. */
export function getSdkSsoLastAccessData(sessionId: string): Promise<{ id: string; workspaceId: string } | null> {
  return asSystem(
    ['AuthSessionWorkspaceAccess'],
    'SDK SSO refresh: the most recently used workspace of a verified session; no ambient tenant context on a public auth route',
    async () => await authSessionService.lastWorkspaceAccess(sessionId),
  );
}
