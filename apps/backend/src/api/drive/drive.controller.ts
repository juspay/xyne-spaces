import { UserStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { config } from '@/config/env';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { driveOAuthStateService, type DriveOAuthPlatform } from '@/services/driveOAuthStateService';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { handleDriveGoogleOAuthCallbackInStateWorkspace } from '@/bypassAcl/apiRouteServices';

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
export const googleCallback = controller(api.drive.googleCallback, async (input) => await handleDriveGoogleOAuthCallbackInStateWorkspace(input));
