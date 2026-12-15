/**
 * User Contacts routes
 *
 * Powers "Add from Google/Microsoft Workspace" in the invite dialog:
 *   GET  /provider        — which provider the signed-in user can import from
 *   GET  /                — the user's provider contacts (requires a stored grant)
 *   POST /oauth/init      — start the incremental contacts OAuth (new scopes)
 *   GET  /oauth/:provider/callback — public, state-bound OAuth callbacks
 *
 * Modeled on the calendar OAuth (api/calendar/oauth, per-user re-auth to add scopes).
 * No req/res: the routes are typed (routes/userContacts.ts before), same answers.
 */

import { AuthProvider, UserStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { AuthorizationCode } from 'simple-oauth2';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { ContractError, controller, redirect } from '@/framework/api';
import { repositories } from '@/database/repositories';
import {
  contactsOAuthStateService,
  type ContactsOAuthPlatform,
  type ContactsOAuthState,
} from '@/services/contactsOAuthStateService';
import {
  isUserContactsConnected,
  listUserContacts,
  persistUserContactsCredentials,
  providerFromAuthProvider,
} from '@/services/userContactsService';
import { appendQueryToReturnPath, sanitizeReturnPath } from '@/integrations/routes/urlHelpers';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { config } from '@/config/env';
import { inWorkspace } from '@/bypassAcl/base';

const GOOGLE_CONTACTS_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
];
const MICROSOFT_CONTACTS_SCOPES = [
  'openid',
  'email',
  'profile',
  'offline_access',
  'Contacts.Read',
  'People.Read',
];

type MicrosoftIdTokenClaims = JWTPayload & {
  email?: string;
  preferred_username?: string;
  xms_edov?: boolean;
  tid?: string;
};

function getGoogleRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/user-contacts/oauth/google/callback`;
}

function getMicrosoftRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/user-contacts/oauth/microsoft/callback`;
}

function createGoogleClient(req: UrlRequest): OAuth2Client {
  const clientId = config.email.clientId;
  const clientSecret = config.email.clientSecret;
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth is not configured');
  }

  return new OAuth2Client(clientId, clientSecret, getGoogleRedirectUri(req));
}

function createMicrosoftClient(): AuthorizationCode {
  const clientId = config.microsoft.clientId;
  const clientSecret = config.microsoft.clientSecret;
  const tenantId = config.microsoft.tenantId || 'common';
  if (!clientId || !clientSecret) {
    throw new Error('Microsoft OAuth is not configured');
  }

  return new AuthorizationCode({
    client: { id: clientId, secret: clientSecret },
    auth: {
      authorizeHost: 'https://login.microsoftonline.com',
      authorizePath: `/${tenantId}/oauth2/v2.0/authorize`,
      tokenHost: 'https://login.microsoftonline.com',
      tokenPath: `/${tenantId}/oauth2/v2.0/token`,
    },
    options: {
      authorizationMethod: 'body',
      bodyFormat: 'form',
    },
  });
}

function getPlatform(body: { platform?: unknown }): ContactsOAuthPlatform {
  return body.platform === 'electron' ? 'electron' : 'web';
}

function defaultReturnPath(workspaceId: string): string {
  return `/${workspaceId}/chat`;
}

function redirectWithResult(
  req: UrlRequest,
  state: Pick<ContactsOAuthState, 'returnPath' | 'workspaceId' | 'platform'>,
  params: URLSearchParams
) {
  const frontendUrl = getFrontendUrl(req);
  const path = appendQueryToReturnPath(
    state.returnPath ?? defaultReturnPath(state.workspaceId),
    params
  );
  if (state.platform === 'electron') {
    return redirect(`${frontendUrl}/launch?path=${encodeURIComponent(path)}`);
  }
  return redirect(`${frontendUrl}${path}`);
}

function redirectWithError(
  req: UrlRequest,
  state: Pick<ContactsOAuthState, 'returnPath' | 'workspaceId' | 'platform'> | null,
  error: string
) {
  const frontendUrl = getFrontendUrl(req);
  if (!state) {
    return redirect(`${frontendUrl}/?contactsImportError=${encodeURIComponent(error)}`);
  }

  return redirectWithResult(req, state, new URLSearchParams({ contactsImportError: error }));
}

async function loadActiveWorkspaceUser(userId: string, workspaceId: string | undefined) {
  const user = await repositories.users.findById(userId);
  if (
    !user ||
    user.status !== UserStatus.ACTIVE ||
    user.leftAt !== null ||
    user.workspaceId !== workspaceId
  ) {
    return null;
  }
  return user;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Runs in the workspace, and as the user, that started the authorization (both stored in the state). */
function inStateWorkspace<T>(state: ContactsOAuthState, fn: () => Promise<T>): Promise<T> {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'contacts oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    fn,
  );
}

async function validateBoundUser(state: ContactsOAuthState) {
  const user = await loadActiveWorkspaceUser(state.ownerUserId, state.workspaceId);
  if (
    !user ||
    normalizeEmail(user.email) !== normalizeEmail(state.expectedEmail) ||
    providerFromAuthProvider(user.authProvider as AuthProvider) !== state.provider
  ) {
    throw new Error('The contacts authorization no longer matches the active workspace user');
  }
  return user;
}

async function verifyMicrosoftIdToken(idToken: string): Promise<MicrosoftIdTokenClaims> {
  const clientId = config.microsoft.clientId;
  const configuredTenant = config.microsoft.tenantId || 'common';
  if (!clientId) throw new Error('Microsoft OAuth is not configured');

  const jwksTenant = configuredTenant === 'common' ? 'common' : configuredTenant;
  const jwks = createRemoteJWKSet(
    new URL(`https://login.microsoftonline.com/${jwksTenant}/discovery/v2.0/keys`)
  );
  const { payload } = await jwtVerify(idToken, jwks, { audience: clientId });
  const claims = payload as MicrosoftIdTokenClaims;
  const tenantId = claims.tid;
  const expectedIssuerTenant = configuredTenant === 'common' ? tenantId : configuredTenant;
  if (
    !expectedIssuerTenant ||
    claims.iss !== `https://login.microsoftonline.com/${expectedIssuerTenant}/v2.0`
  ) {
    throw new Error('Microsoft ID token has an invalid issuer');
  }
  if (claims.xms_edov !== true) {
    throw new Error('Microsoft account email is not verified');
  }
  return claims;
}

function getTokenExpiry(token: Record<string, unknown>): Date | undefined {
  const expiresAt = token.expires_at;
  if (expiresAt instanceof Date) return expiresAt;
  if (typeof expiresAt === 'string' || typeof expiresAt === 'number') {
    const parsed = new Date(expiresAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const expiresIn = Number(token.expires_in);
  return Number.isFinite(expiresIn) && expiresIn > 0
    ? new Date(Date.now() + expiresIn * 1000)
    : undefined;
}

/** GET /provider — the provider the signed-in user can import contacts from. */
export const currentProvider = controller(api.userContacts.provider, async (input, reply) => {
  try {
    const authenticatedUserId = input.user?.id;
    if (!authenticatedUserId) {
      throw new ContractError(401, { success: false, error: 'authentication_required' });
    }

    const user = await repositories.users.findById(authenticatedUserId);
    const provider = user ? providerFromAuthProvider(user.authProvider as AuthProvider) : null;
    reply.status(200);
    reply.header('Cache-Control', 'no-store');
    return { success: true as const, provider };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[USER_CONTACTS] Failed to resolve provider', error);
    throw new ContractError(500, { success: false, error: 'contacts_provider_lookup_failed' });
  }
});

/** GET / — the signed-in user's provider contacts. */
export const list = controller(api.userContacts.list, async (input, reply) => {
  try {
    const authenticatedUserId = input.user?.id;
    if (!authenticatedUserId) {
      throw new ContractError(401, { success: false, error: 'authentication_required' });
    }

    const user = await repositories.users.findById(authenticatedUserId);
    if (!user) {
      throw new ContractError(403, { success: false, error: 'inactive_workspace_user' });
    }

    const provider = providerFromAuthProvider(user.authProvider as AuthProvider);
    if (!provider) {
      return { success: true as const, provider: null, connected: false, contacts: [] };
    }

    const connected = await isUserContactsConnected(user.id, provider);
    if (!connected) {
      return { success: true as const, provider, connected: false, contacts: [] };
    }

    const contacts = await listUserContacts(user.id, provider);
    // The response is user-specific at a fixed URL — caching it lets a browser
    // serve the previous user's contacts (and skip OAuth) after logout/login.
    reply.status(200);
    reply.header('Cache-Control', 'no-store');
    return { success: true as const, provider, connected: true, contacts };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[USER_CONTACTS] Failed to list contacts', error);
    throw new ContractError(500, { success: false, error: 'contacts_list_failed' });
  }
});

/** POST /oauth/init — start the incremental contacts authorization. */
export const oauthInit = controller(api.userContacts.oauthInit, async (input) => {
  try {
    const authenticatedUserId = input.user?.id;
    if (!authenticatedUserId) {
      throw new ContractError(401, { success: false, error: 'authentication_required' });
    }

    const user = await loadActiveWorkspaceUser(authenticatedUserId, input.user?.workspaceId);
    if (!user) {
      throw new ContractError(403, { success: false, error: 'inactive_workspace_user' });
    }

    const provider = providerFromAuthProvider(user.authProvider as AuthProvider);
    if (!provider) {
      throw new ContractError(400, { success: false, error: 'unsupported_contacts_provider' });
    }

    const platform = getPlatform(input.body);
    const returnPath = sanitizeReturnPath(input.body.returnPath);
    const { state, codeChallenge } = await contactsOAuthStateService.create({
      provider,
      ownerUserId: user.id,
      workspaceId: user.workspaceId,
      expectedEmail: user.email,
      ...(returnPath ? { returnPath } : {}),
      platform,
    });

    let authUrl: string;
    if (provider === 'GOOGLE') {
      authUrl = createGoogleClient(input).generateAuthUrl({
        access_type: 'offline',
        scope: GOOGLE_CONTACTS_SCOPES,
        prompt: 'consent',
        include_granted_scopes: true,
        login_hint: user.email,
        redirect_uri: getGoogleRedirectUri(input),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
      });
    } else {
      authUrl = createMicrosoftClient().authorizeURL({
        redirect_uri: getMicrosoftRedirectUri(input),
        scope: MICROSOFT_CONTACTS_SCOPES,
        state,
        prompt: 'consent',
        login_hint: user.email,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      } as Record<string, string | string[]>);
    }

    logger.info('[USER_CONTACTS][OAUTH] Authorization initialized', {
      provider,
      ownerUserId: user.id,
      workspaceId: user.workspaceId,
      platform,
    });
    return { success: true as const, provider, authUrl };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[USER_CONTACTS][OAUTH] Failed to initialize authorization', error);
    throw new ContractError(500, { success: false, error: 'contacts_oauth_init_failed' });
  }
});

/** GET /oauth/google/callback (public): stores the Google contacts grant, then back to the app. */
export const oauthGoogleCallback = controller(api.userContacts.oauthGoogleCallback, async (input) => {
  const stateParam = input.query.state ?? '';
  let peekedState: ContactsOAuthState | null = null;

  try {
    // Always resolve the pending state first — every security decision below
    // uses only this server-validated value, never the query params.
    peekedState = await contactsOAuthStateService.peek(stateParam);

    if (!peekedState) {
      return redirectWithError(input, null, 'missing_or_expired_state');
    }

    const state = await contactsOAuthStateService.consume(stateParam);
    if (!state || state.provider !== 'GOOGLE') {
      return redirectWithError(input, peekedState, 'invalid_oauth_state');
    }

    // A cancelled consent (error=..., no code) and a missing code both fail the
    // token exchange and land in the catch below, which maps the reason — no
    // user input gates the state handling above.
    const code = input.query.code ?? '';
    const user = await inStateWorkspace(state, async () => await validateBoundUser(state));
    const client = createGoogleClient(input);
    const { tokens } = await client.getToken({
      code,
      redirect_uri: getGoogleRedirectUri(input),
      codeVerifier: state.codeVerifier,
    });
    if (!tokens.id_token || !tokens.access_token || !tokens.refresh_token) {
      throw new Error('Google did not return the required contacts credentials');
    }

    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.email.clientId,
    });
    const payload = ticket.getPayload();
    if (
      !payload?.email ||
      payload.email_verified !== true ||
      normalizeEmail(payload.email) !== normalizeEmail(state.expectedEmail)
    ) {
      throw new Error('Google account does not match the signed-in user');
    }

    // Narrowed above; captured so the narrowing holds inside the scoped call.
    const { email } = payload;
    const { refresh_token: refreshToken, access_token: accessToken } = tokens;
    const sourceId = await inStateWorkspace(state, async () => await persistUserContactsCredentials({
      provider: 'GOOGLE',
      email,
      refreshToken,
      accessToken,
      ...(tokens.expiry_date ? { accessTokenExpiry: new Date(tokens.expiry_date) } : {}),
      ownerUserId: user.id,
    }));

    logger.info('[USER_CONTACTS][GOOGLE][OAUTH] Authorization completed', {
      ownerUserId: user.id,
      workspaceId: state.workspaceId,
      sourceId,
    });
    return redirectWithResult(input, state, new URLSearchParams({ contactsImport: 'success' }));
  } catch (error) {
    // A cancelled consent arrives as error=... with no code, so the token
    // exchange above threw — map it back to the cancel reason. The reason pick
    // is data (a string), never a gate in front of the security checks.
    const reason = input.query.error ? 'authorization_denied' : 'google_contacts_oauth_failed';
    logger.error('[USER_CONTACTS][GOOGLE][OAUTH] Callback failed', error);
    return redirectWithError(input, peekedState, reason);
  }
});

/** GET /oauth/microsoft/callback (public): stores the Microsoft contacts grant, then back to the app. */
export const oauthMicrosoftCallback = controller(api.userContacts.oauthMicrosoftCallback, async (input) => {
  const stateParam = input.query.state ?? '';
  let peekedState: ContactsOAuthState | null = null;

  try {
    // Always resolve the pending state first — every security decision below
    // uses only this server-validated value, never the query params.
    peekedState = await contactsOAuthStateService.peek(stateParam);

    if (!peekedState) {
      return redirectWithError(input, null, 'missing_or_expired_state');
    }

    const state = await contactsOAuthStateService.consume(stateParam);
    if (!state || state.provider !== 'MICROSOFT') {
      return redirectWithError(input, peekedState, 'invalid_oauth_state');
    }

    // A cancelled consent (error=..., no code) and a missing code both fail the
    // token exchange and land in the catch below, which maps the reason — no
    // user input gates the state handling above.
    const code = input.query.code ?? '';
    const user = await inStateWorkspace(state, async () => await validateBoundUser(state));
    const microsoftClient = createMicrosoftClient();
    const tokenResult = await microsoftClient.getToken({
      code,
      redirect_uri: getMicrosoftRedirectUri(input),
      scope: MICROSOFT_CONTACTS_SCOPES.join(' '),
      code_verifier: state.codeVerifier,
    } as Parameters<typeof microsoftClient.getToken>[0]);
    const token = tokenResult.token as Record<string, unknown>;
    const idToken = typeof token.id_token === 'string' ? token.id_token : '';
    const accessToken = typeof token.access_token === 'string' ? token.access_token : '';
    const refreshToken = typeof token.refresh_token === 'string' ? token.refresh_token : '';
    if (!idToken || !accessToken || !refreshToken) {
      throw new Error('Microsoft did not return the required contacts credentials');
    }

    const claims = await verifyMicrosoftIdToken(idToken);
    const providerEmail = claims.email ?? claims.preferred_username;
    if (
      !providerEmail ||
      normalizeEmail(providerEmail) !== normalizeEmail(state.expectedEmail)
    ) {
      throw new Error('Microsoft account does not match the signed-in user');
    }

    const sourceId = await inStateWorkspace(state, async () => await persistUserContactsCredentials({
      provider: 'MICROSOFT',
      email: providerEmail,
      refreshToken,
      accessToken,
      ...(getTokenExpiry(token) ? { accessTokenExpiry: getTokenExpiry(token) } : {}),
      ownerUserId: user.id,
    }));

    logger.info('[USER_CONTACTS][MICROSOFT][OAUTH] Authorization completed', {
      ownerUserId: user.id,
      workspaceId: state.workspaceId,
      sourceId,
    });
    return redirectWithResult(input, state, new URLSearchParams({ contactsImport: 'success' }));
  } catch (error) {
    // Same as the Google catch: a cancelled consent (error=..., no code) failed
    // the token exchange — map it back to the cancel reason.
    const reason = input.query.error ? 'authorization_denied' : 'microsoft_contacts_oauth_failed';
    logger.error('[USER_CONTACTS][MICROSOFT][OAUTH] Callback failed', error);
    return redirectWithError(input, peekedState, reason);
  }
});
