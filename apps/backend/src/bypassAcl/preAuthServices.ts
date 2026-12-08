import { db } from '@/database/client';
import type { AuthV2Controller } from '@/controllers/authV2Controller';
import type { EmailAuthController } from '@/controllers/emailAuthController';
import type { MicrosoftAuthController } from '@/controllers/microsoftAuthController';
import { asSystem, type TableName } from './base';

/**
 * Pre-login routes: login, OAuth callbacks and code exchanges, refresh, sign-up and password reset.
 * They run before any session exists, read org-level rows (OrgMember, AuthSession) that carry no
 * workspaceId, and look a person up across every workspace of their org, so each runs as system.
 * The handler bodies stay in their controllers (`run<Name>`); each operation here runs one of them.
 */
const PRE_AUTH_TABLES: TableName[] = [
  'User', 'OrgMember', 'OrgMemberCredential', 'AuthSession', 'AuthSessionWorkspaceAccess',
  'Workspace', 'WorkspaceOrganization', 'Organization', 'Invitation',
];

export function electronExchangeAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runDispatchElectronExchange']>) {
  return asSystem(PRE_AUTH_TABLES, 'Electron code exchange (Google or Microsoft): signs the user in from an OAuth code; no session exists yet', () => self.runDispatchElectronExchange(...args));
}

export function googleCallbackAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runHandleCallback']>) {
  return asSystem(PRE_AUTH_TABLES, 'Google OAuth callback: finds or creates the user and opens the session; no session exists yet', () => self.runHandleCallback(...args));
}

export function refreshSessionAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runRefreshSession']>) {
  return asSystem(PRE_AUTH_TABLES, 'refresh-session: re-issues the access token from the refresh cookie; the expired token gives no context', () => self.runRefreshSession(...args));
}

export function googleElectronCodeExchangeAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runExchangeElectronCode']>) {
  return asSystem(PRE_AUTH_TABLES, 'Google Electron code exchange: signs the user in from an OAuth code; no session exists yet', () => self.runExchangeElectronCode(...args));
}

export function googleMobileCodeExchangeAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runExchangeMobileCode']>) {
  return asSystem(PRE_AUTH_TABLES, 'Google mobile code exchange: signs the user in from an OAuth code; no session exists yet', () => self.runExchangeMobileCode(...args));
}

export function loginWorkspaceAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runLoginWorkspace']>) {
  return asSystem(PRE_AUTH_TABLES, 'workspace pick after login: lists the member\'s workspaces across the org before one is chosen', () => self.runLoginWorkspace(...args));
}

export function createOrgAsSystem(self: AuthV2Controller, ...args: Parameters<AuthV2Controller['runCreateOrg']>) {
  return asSystem(PRE_AUTH_TABLES, 'sign-up: creates the organization and its first workspace; no workspace exists yet', () => self.runCreateOrg(...args));
}

export function emailLoginAsSystem(self: EmailAuthController, ...args: Parameters<EmailAuthController['runLogin']>) {
  return asSystem(PRE_AUTH_TABLES, 'email login: looks up the org member by email and opens the session; no session exists yet', () => self.runLogin(...args));
}

export function emailResetCodeRequestAsSystem(self: EmailAuthController, ...args: Parameters<EmailAuthController['runRequestResetCode']>) {
  return asSystem(PRE_AUTH_TABLES, 'forgot password: looks up the org member by email to send a reset code; no session exists', () => self.runRequestResetCode(...args));
}

export function emailPasswordResetAsSystem(self: EmailAuthController, ...args: Parameters<EmailAuthController['runResetPassword']>) {
  return asSystem(PRE_AUTH_TABLES, 'password reset: checks the code and stores the new password for the org member; no session exists', () => self.runResetPassword(...args));
}

export function microsoftCallbackAsSystem(self: MicrosoftAuthController, ...args: Parameters<MicrosoftAuthController['runHandleCallback']>) {
  return asSystem(PRE_AUTH_TABLES, 'Microsoft OAuth callback: finds or creates the user and opens the session; no session exists yet', () => self.runHandleCallback(...args));
}

export function microsoftMobileExchangeAsSystem(self: MicrosoftAuthController, ...args: Parameters<MicrosoftAuthController['runExchangeMobile']>) {
  return asSystem(PRE_AUTH_TABLES, 'Microsoft mobile code exchange: signs the user in from an OAuth code; no session exists yet', () => self.runExchangeMobile(...args));
}

/**
 * Session check on every logged-in request (middleware/auth.ts): loads the token's user and org
 * member before req.user is set, so there is no context yet. The token is already verified;
 * OrgMember is org-level and has no workspaceId.
 */
export function findSessionPrincipal(userId: string, memberId: string) {
  return asSystem(
    ['User', 'OrgMember'],
    'session check: loads the verified token\'s user and org member before req.user exists',
    () =>
      Promise.all([
        db.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            role: true,
            email: true,
            name: true,
            displayName: true,
            status: true,
            leftAt: true,
            workspaceId: true,
            orgMemberId: true,
            providerUserId: true,
            authProvider: true,
          },
        }),
        db.orgMember.findUnique({
          where: { memberId },
          select: { role: true, leftAt: true },
        }),
      ]),
  );
}
