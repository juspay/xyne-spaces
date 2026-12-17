import { UserStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { ContractError, type ControllerFn, controller, redirect } from '@/framework/api';
import { driveOAuthStateService, type DriveOAuthPlatform, type DriveOAuthState } from '@/services/driveOAuthStateService';
import { persistDriveOAuthCredentials } from '@/services/driveTokenService';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { inWorkspace } from '@/bypassAcl/base';

/** The Drive import's Google OAuth (routes/driveOAuth.ts before): no req/res, same answers. */

// ONLY the Drive scope — no openid/email/profile, and no include_granted_scopes (see
// generateAuthUrl below). Requesting identity scopes (or re-affirming them via
// include_granted_scopes) makes Google render a "You're signing back in to Xyne"
// screen; with just drive.readonly in isolation the user sees only the "Xyne wants
// access to your Drive files" permission card. The active login session is untouched.
const GOOGLE_DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

function getGoogleRedirectUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/drive/oauth/google/callback`;
}

function createGoogleClient(req: UrlRequest): OAuth2Client {
  const clientId = config.email.clientId;
  const clientSecret = config.email.clientSecret;
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth is not configured');
  }
  return new OAuth2Client(clientId, clientSecret, getGoogleRedirectUri(req));
}

function getPlatform(body: { platform?: unknown }): DriveOAuthPlatform {
  return body.platform === 'electron' ? 'electron' : 'web';
}

function sanitizeReturnPath(frontendUrl: string, returnPath: unknown): string {
  if (typeof returnPath !== 'string' || !returnPath.startsWith('/')) return '/';
  try {
    const url = new URL(returnPath, frontendUrl);
    if (url.origin !== new URL(frontendUrl).origin) return '/';
    return `${url.pathname}${url.search}`;
  } catch {
    return '/';
  }
}

function buildReturnUrl(frontendUrl: string, returnPath: string, extra: Record<string, string>): string {
  const url = new URL(returnPath || '/', frontendUrl);
  for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
  return url.toString();
}

function redirectToFrontend(req: UrlRequest, params: Record<string, string>, returnPath = '/') {
  return redirect(buildReturnUrl(getFrontendUrl(req), returnPath, params));
}

/** POST /drive/oauth/google/init (login): Google's consent URL for the caller's Drive. */
export const googleInit = controller(api.drive.googleInit, async (input) => {
  try {
    const authenticatedUserId = input.user?.id;
    if (!authenticatedUserId) {
      throw new ContractError(401, { success: false, error: 'authentication_required' });
    }
    const user = await repositories.users.findById(authenticatedUserId);
    if (!user || user.status !== UserStatus.ACTIVE || user.leftAt !== null || user.workspaceId !== input.user?.workspaceId) {
      throw new ContractError(403, { success: false, error: 'inactive_workspace_user' });
    }
    const platform = getPlatform(input.body);
    const returnPath = sanitizeReturnPath(getFrontendUrl(input), input.body.returnPath);
    const { state, codeChallenge } = await driveOAuthStateService.create({
      ownerUserId: user.id,
      workspaceId: user.workspaceId,
      expectedEmail: user.email,
      platform,
      returnPath,
    });
    const authUrl = createGoogleClient(input).generateAuthUrl({
      access_type: 'offline',
      scope: GOOGLE_DRIVE_SCOPES,
      prompt: 'consent',
      // NOTE: intentionally NOT setting include_granted_scopes. With the same OAuth
      // client used for login, that flag makes Google re-affirm the existing
      // openid/profile grant and inserts a "You're signing back in to Xyne" identity
      // screen before the Drive consent. Requesting drive.readonly in isolation shows
      // only the "Xyne wants access to your Drive files" card. We don't need the
      // token to carry identity scopes, so there's no downside.
      login_hint: user.email,
      redirect_uri: getGoogleRedirectUri(input),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });
    logger.info('[DRIVE_IMPORT][OAUTH] Authorization initialized', { ownerUserId: user.id, workspaceId: user.workspaceId, platform });
    return { success: true as const, authUrl };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DRIVE_IMPORT][OAUTH] Failed to initialize authorization', error);
    throw new ContractError(500, { success: false, error: 'drive_oauth_init_failed' });
  }
});

/** GET /drive/oauth/google/callback (public): stores the Drive credentials, then back to the app. */
const googleCallbackInScope: ControllerFn<typeof api.drive.googleCallback, Record<never, never>> = async (input) => {
  const stateParam = input.query.state ?? '';
  // Where to send the user back to in the SPA; filled in once we read the state.
  let returnPath = '/';
  try {
    // Resolve the callback against SERVER-issued, single-use state FIRST, so every
    // subsequent decision keys off this server-controlled result rather than the raw
    // query params. A forged / absent / expired `state` consumes to null and is
    // rejected before anything sensitive runs — the authorization gate cannot be
    // bypassed by user-supplied input (CodeQL js/user-controlled-bypass,
    // CWE-807 / CWE-290). `consume` is atomic (GET+DEL), so it also self-cleans.
    const state: DriveOAuthState | null = stateParam ? await driveOAuthStateService.consume(stateParam) : null;
    if (!state) {
      return redirectToFrontend(input, { driveOAuthError: 'missing_or_expired_state' }, returnPath);
    }
    returnPath = state.returnPath;

    // The request is now bound to valid server state; branch on Google's response.
    if (input.query.error) {
      return redirectToFrontend(input, { driveOAuthError: 'authorization_denied' }, returnPath);
    }
    const code = input.query.code ?? '';
    if (!code) {
      return redirectToFrontend(input, { driveOAuthError: 'missing_or_expired_state' }, returnPath);
    }

    const user = await repositories.users.findById(state.ownerUserId);
    if (!user || user.workspaceId !== state.workspaceId) {
      throw new Error('The Drive authorization no longer matches the active workspace user');
    }
    const client = createGoogleClient(input);
    const { tokens } = await client.getToken({ code, redirect_uri: getGoogleRedirectUri(input), codeVerifier: state.codeVerifier });
    // We request only drive.readonly (no openid), so there's no id_token to verify.
    // The flow is bound to the signed-in user via single-use, server-issued state,
    // and login_hint pre-selects their account. Whichever Google account the user
    // authorizes is the Drive we read on their behalf — their choice, no identity
    // scope needed. displayName uses the app-side email for reference only.
    if (!tokens.access_token || !tokens.refresh_token) {
      throw new Error('Google did not return the required Drive credentials');
    }
    await persistDriveOAuthCredentials({
      ownerUserId: user.id,
      workspaceId: state.workspaceId,
      email: state.expectedEmail,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
    });
    logger.info('[DRIVE_IMPORT][OAUTH] Authorization completed', { ownerUserId: user.id, workspaceId: state.workspaceId });
    return redirectToFrontend(input, { driveOAuth: 'success' }, returnPath);
  } catch (error) {
    logger.error('[DRIVE_IMPORT][OAUTH] Callback failed', error);
    return redirectToFrontend(input, { driveOAuthError: 'google_drive_oauth_failed' }, returnPath);
  }
};

/** Runs the callback in the workspace, and as the user, that started it (both stored in the OAuth state). */
export const googleCallback = controller(api.drive.googleCallback, async (input, reply) => {
  const stateParam = input.query.state ?? '';
  const state = stateParam ? await driveOAuthStateService.peek(stateParam) : null;
  return inWorkspace(
    ['ExternalSource', 'User'],
    'drive oauth callback: store the Drive credentials, in the workspace that started it',
    state ? { userId: state.ownerUserId, workspaceId: state.workspaceId } : null,
    async () => await googleCallbackInScope(input, reply),
  );
});
