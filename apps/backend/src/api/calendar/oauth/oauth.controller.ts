import { AuthProvider, UserStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { AuthorizationCode } from 'simple-oauth2';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { ContractError, controller, redirect } from '@/framework/api';
import { repositories } from '@/database/repositories';
import { persistCalendarOAuthCredentials } from '@/services/calendarTokenRefresh';
import {
  calendarOAuthStateService,
  type CalendarOAuthPlatform,
  type CalendarOAuthState,
} from '@/services/calendarOAuthStateService';
import {
  buildCalendarOAuthRedirect,
  isCalendarOAuthStateBoundToUser,
  normalizeCalendarOAuthEmail,
  providerFromAuthProvider,
} from '@/services/calendarOAuthFlow';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { config } from '@/config/env';
import { inWorkspace } from '@/bypassAcl/base';

/** The calendar-only OAuth (routes/calendarOAuth.ts before): no req/res, same answers. */

const GOOGLE_CALENDAR_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];
/**
 * Extra scopes for Google Meet's own transcripts (services/googleMeetApi.ts):
 * read a meeting's transcript, and turn automatic transcription on for it.
 * Only requested when GOOGLE_MEET_TRANSCRIPTS_ENABLED is set.
 */
export const GOOGLE_MEET_TRANSCRIPT_SCOPES = [
  'https://www.googleapis.com/auth/meetings.space.readonly',
  'https://www.googleapis.com/auth/meetings.space.settings',
];
function googleCalendarScopes(): string[] {
  return config.meetTranscripts.enabled
    ? [...GOOGLE_CALENDAR_SCOPES, ...GOOGLE_MEET_TRANSCRIPT_SCOPES]
    : GOOGLE_CALENDAR_SCOPES;
}
const MICROSOFT_CALENDAR_SCOPES = [
  'openid',
  'email',
  'profile',
  'User.Read',
  'offline_access',
  'Calendars.Read',
];

type MicrosoftIdTokenClaims = JWTPayload & {
  email?: string;
  preferred_username?: string;
  xms_edov?: boolean;
  tid?: string;
};

function getGoogleRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/calendar/oauth/google/callback`;
}

function getMicrosoftRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/calendar/oauth/microsoft/callback`;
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

function getPlatform(body: { platform?: unknown }): CalendarOAuthPlatform {
  return body.platform === 'electron' ? 'electron' : 'web';
}

function redirectWithError(
  req: UrlRequest,
  state: Pick<CalendarOAuthState, 'workspaceId' | 'platform'> | null,
  error: string
) {
  const frontendUrl = getFrontendUrl(req);
  if (!state) {
    return redirect(`${frontendUrl}/?calendarOAuthError=${encodeURIComponent(error)}`);
  }

  return redirect(buildCalendarOAuthRedirect(frontendUrl, state, { calendarOAuthError: error }));
}

/** Runs in the workspace, and as the user, that started the authorization (both stored in the state). */
function inStateWorkspace<T>(state: CalendarOAuthState, fn: () => Promise<T>): Promise<T> {
  return inWorkspace(
    ['User', 'ExternalSource'],
    'calendar oauth callback: check the bound user and store the credentials, in the workspace that started it',
    { userId: state.ownerUserId, workspaceId: state.workspaceId },
    fn,
  );
}

async function validateBoundUser(state: CalendarOAuthState) {
  const user = (await repositories.users.findById(
    state.ownerUserId,
  )) as Parameters<typeof isCalendarOAuthStateBoundToUser>[1];
  if (!isCalendarOAuthStateBoundToUser(state, user)) {
    throw new Error('The calendar authorization no longer matches the active workspace user');
  }
  return user;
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

/** POST /calendar/oauth/init (login): the consent URL of the caller's login provider. */
export const init = controller(api.calendar.oauth.init, async (input) => {
  try {
    const authenticatedUserId = input.user?.id;
    if (!authenticatedUserId) {
      throw new ContractError(401, { success: false, error: 'authentication_required' });
    }

    const user = await repositories.users.findById(authenticatedUserId);
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      user.leftAt !== null ||
      user.workspaceId !== input.user?.workspaceId
    ) {
      throw new ContractError(403, { success: false, error: 'inactive_workspace_user' });
    }

    const provider = providerFromAuthProvider(user.authProvider as AuthProvider);
    if (!provider) {
      throw new ContractError(400, { success: false, error: 'unsupported_calendar_provider' });
    }

    const platform = getPlatform(input.body);
    const { state, codeChallenge } = await calendarOAuthStateService.create({
      provider,
      ownerUserId: user.id,
      workspaceId: user.workspaceId,
      expectedEmail: user.email,
      platform,
    });

    let authUrl: string;
    if (provider === 'GOOGLE') {
      authUrl = createGoogleClient(input).generateAuthUrl({
        access_type: 'offline',
        scope: googleCalendarScopes(),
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
        scope: MICROSOFT_CALENDAR_SCOPES,
        state,
        prompt: 'consent',
        login_hint: user.email,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      } as Record<string, string | string[]>);
    }

    logger.info('[CALENDAR_SYNC][OAUTH] Authorization initialized', {
      provider,
      ownerUserId: user.id,
      workspaceId: user.workspaceId,
      platform,
    });
    return { success: true as const, provider, authUrl };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[CALENDAR_SYNC][OAUTH] Failed to initialize authorization', error);
    throw new ContractError(500, { success: false, error: 'calendar_oauth_init_failed' });
  }
});

/** GET /calendar/oauth/google/callback (public): stores the Google calendar credentials, then back to the app. */
export const googleCallback = controller(api.calendar.oauth.googleCallback, async (input) => {
  const stateParam = input.query.state ?? '';
  let peekedState: CalendarOAuthState | null = null;

  try {
    peekedState = stateParam ? await calendarOAuthStateService.peek(stateParam) : null;
    if (input.query.error) {
      if (stateParam) await calendarOAuthStateService.delete(stateParam);
      return redirectWithError(input, peekedState, 'authorization_denied');
    }

    const code = input.query.code ?? '';
    if (!code || !stateParam || !peekedState) {
      if (stateParam) await calendarOAuthStateService.delete(stateParam);
      return redirectWithError(input, peekedState, 'missing_or_expired_state');
    }

    const state = await calendarOAuthStateService.consume(stateParam);
    if (!state || state.provider !== 'GOOGLE') {
      return redirectWithError(input, peekedState, 'invalid_oauth_state');
    }

    const user = await inStateWorkspace(state, async () => await validateBoundUser(state));
    const client = createGoogleClient(input);
    const { tokens } = await client.getToken({
      code,
      redirect_uri: getGoogleRedirectUri(input),
      codeVerifier: state.codeVerifier,
    });
    if (!tokens.id_token || !tokens.access_token || !tokens.refresh_token) {
      throw new Error('Google did not return the required calendar credentials');
    }

    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.email.clientId,
    });
    const payload = ticket.getPayload();
    if (
      !payload?.email ||
      payload.email_verified !== true ||
      normalizeCalendarOAuthEmail(payload.email) !==
        normalizeCalendarOAuthEmail(state.expectedEmail)
    ) {
      throw new Error('Google account does not match the signed-in user');
    }

    // Narrowed above; captured so the narrowing holds inside the scoped call.
    const { email } = payload;
    const { refresh_token: refreshToken, access_token: accessToken } = tokens;
    const sourceId = await inStateWorkspace(state, async () => await persistCalendarOAuthCredentials({
      provider: AuthProvider.GOOGLE,
      email,
      refreshToken,
      accessToken,
      accessTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
      ownerUserId: user.id,
    }));
    if (!sourceId) throw new Error('Failed to persist Google Calendar credentials');

    logger.info('[CALENDAR_SYNC][GOOGLE][OAUTH] Authorization completed', {
      ownerUserId: user.id,
      workspaceId: state.workspaceId,
      sourceId,
    });
    return redirect(
      buildCalendarOAuthRedirect(getFrontendUrl(input), state, {
        calendarOAuth: 'success',
        syncCalendar: 'true',
      })
    );
  } catch (error) {
    logger.error('[CALENDAR_SYNC][GOOGLE][OAUTH] Callback failed', error);
    return redirectWithError(input, peekedState, 'google_calendar_oauth_failed');
  }
});

/** GET /calendar/oauth/microsoft/callback (public): stores the Microsoft calendar credentials, then back to the app. */
export const microsoftCallback = controller(api.calendar.oauth.microsoftCallback, async (input) => {
  const stateParam = input.query.state ?? '';
  let peekedState: CalendarOAuthState | null = null;

  try {
    peekedState = stateParam ? await calendarOAuthStateService.peek(stateParam) : null;
    if (input.query.error) {
      if (stateParam) await calendarOAuthStateService.delete(stateParam);
      return redirectWithError(input, peekedState, 'authorization_denied');
    }

    const code = input.query.code ?? '';
    if (!code || !stateParam || !peekedState) {
      if (stateParam) await calendarOAuthStateService.delete(stateParam);
      return redirectWithError(input, peekedState, 'missing_or_expired_state');
    }

    const state = await calendarOAuthStateService.consume(stateParam);
    if (!state || state.provider !== 'MICROSOFT') {
      return redirectWithError(input, peekedState, 'invalid_oauth_state');
    }

    const user = await inStateWorkspace(state, async () => await validateBoundUser(state));
    const microsoftClient = createMicrosoftClient();
    const tokenResult = await microsoftClient.getToken({
      code,
      redirect_uri: getMicrosoftRedirectUri(input),
      scope: MICROSOFT_CALENDAR_SCOPES.join(' '),
      code_verifier: state.codeVerifier,
    } as Parameters<typeof microsoftClient.getToken>[0]);
    const token = tokenResult.token as Record<string, unknown>;
    const idToken = typeof token.id_token === 'string' ? token.id_token : '';
    const accessToken = typeof token.access_token === 'string' ? token.access_token : '';
    const refreshToken = typeof token.refresh_token === 'string' ? token.refresh_token : '';
    if (!idToken || !accessToken || !refreshToken) {
      throw new Error('Microsoft did not return the required calendar credentials');
    }

    const claims = await verifyMicrosoftIdToken(idToken);
    const providerEmail = claims.email ?? claims.preferred_username;
    if (
      !providerEmail ||
      normalizeCalendarOAuthEmail(providerEmail) !==
        normalizeCalendarOAuthEmail(state.expectedEmail)
    ) {
      throw new Error('Microsoft account does not match the signed-in user');
    }

    const sourceId = await inStateWorkspace(state, async () => await persistCalendarOAuthCredentials({
      provider: AuthProvider.MICROSOFT,
      email: providerEmail,
      refreshToken,
      accessToken,
      accessTokenExpiry: getTokenExpiry(token),
      ownerUserId: user.id,
    }));
    if (!sourceId) throw new Error('Failed to persist Microsoft Calendar credentials');

    logger.info('[CALENDAR_SYNC][MICROSOFT][OAUTH] Authorization completed', {
      ownerUserId: user.id,
      workspaceId: state.workspaceId,
      sourceId,
    });
    return redirect(
      buildCalendarOAuthRedirect(getFrontendUrl(input), state, {
        calendarOAuth: 'success',
        syncCalendar: 'true',
      })
    );
  } catch (error) {
    logger.error('[CALENDAR_SYNC][MICROSOFT][OAUTH] Callback failed', error);
    return redirectWithError(input, peekedState, 'microsoft_calendar_oauth_failed');
  }
});
