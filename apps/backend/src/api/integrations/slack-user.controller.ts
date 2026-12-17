import { api } from '@xyne/spec';
/**
 * Slack User OAuth routes — per-agent "send as user" token management.
 *
 * Agents do a one-time Slack OAuth to get a user token (xoxp-) so replies
 * from Desk appear under their own Slack identity instead of the bot.
 *
 * 1. GET  /connect     — initiate OAuth redirect (auth required)
 * 2. GET  /callback    — handle Slack redirect (unauthenticated)
 * 3. GET  /status      — check if current user is connected (auth required)
 * 4. DELETE /disconnect — remove user token (auth required)
 *
 * Typed routes (integrations/routes/slack-user-auth.ts before): no req/res, same answers.
 */

import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import crypto from 'crypto';
import { db } from '@/database/client';
import { redisService } from '@/services/redisService';
import { encrypt, decrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { getBackendUrl, getFrontendUrl } from '@/utils/publicUrls';
import { ContractError, type ControllerFn, controller, redirect } from '@/framework/api';
import { inWorkspace } from '@/bypassAcl/base';

const TAG = '[SlackUserAuth]';

const OAUTH_STATE_KEY_PREFIX = 'slack_user_oauth_state:';
const OAUTH_STATE_TTL_SECONDS = 60 * 60; // 1 hour

type SlackUserOAuthState = {
  userId: string;
  workspaceId: string;
  platform?: 'electron' | 'web';
};

/**
 * GET /api/integrations/slack-user/connect
 * Initiates Slack OAuth flow to get a user token.
 */
export const connect = controller(api.integrations.slackUser.connect, async (input) => {
    try {
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const platform = input.query.platform === 'electron' ? 'electron' : 'web';

      // Look up workspace-level Slack ExternalSource for clientId/clientSecret
      const slackSource = await db.externalSource.findFirst({
        where: { workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
      });
      if (!slackSource) {
        throw new ContractError(503, { error: 'Slack is not connected for this workspace' });
      }

      const creds = JSON.parse(decrypt(slackSource.credentials)) as {
        clientId?: string;
        clientSecret?: string;
      };
      if (!creds.clientId || !creds.clientSecret) {
        throw new ContractError(503, {
          error: 'Slack app credentials (clientId/clientSecret) not configured. Update the workspace Slack source.',
        });
      }

      // Generate state for CSRF protection
      const state = crypto.randomBytes(24).toString('hex');
      await redisService.set(
        `${OAUTH_STATE_KEY_PREFIX}${state}`,
        JSON.stringify({ userId, workspaceId, platform } satisfies SlackUserOAuthState),
        OAUTH_STATE_TTL_SECONDS,
      );

      const redirectUri = `${getBackendUrl(input)}/api/integrations/slack-user/callback`;

      const params = new URLSearchParams({
        client_id: creds.clientId,
        user_scope: 'chat:write',
        redirect_uri: redirectUri,
        state,
      });

      logger.info(`${TAG} Redirecting to Slack OAuth for user token`, { userId });
      return redirect(`https://slack.com/oauth/v2/authorize?${params}`);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error initiating Slack user OAuth`, { error });
      throw new ContractError(500, { error: 'Failed to initiate Slack OAuth' });
    }
  });

/**
 * GET /api/integrations/slack-user/callback
 * Handles the Slack OAuth redirect. Exchanges code for user token.
 */
const callbackInScope: ControllerFn<typeof api.integrations.slackUser.callback, Record<never, never>> = async (input) => {
  let frontendUrl: string;
  try {
    frontendUrl = getFrontendUrl(input);
  } catch {
    frontendUrl = 'http://localhost:5173';
  }

  try {
    const { code, state, error: oauthError } = input.query;

    if (oauthError) {
      logger.warn(`${TAG} OAuth error from Slack`, { error: oauthError });
      return redirect(`${frontendUrl}/support?slackUserError=${encodeURIComponent(String(oauthError))}`);
    }

    if (!code || !state) {
      return redirect(`${frontendUrl}/support?slackUserError=missing_code_or_state`);
    }

    // Retrieve and delete state from Redis
    const stateKey = `${OAUTH_STATE_KEY_PREFIX}${state}`;
    const raw = await redisService.get(stateKey);
    if (!raw) {
      return redirect(`${frontendUrl}/support?slackUserError=expired_state`);
    }
    await redisService.del(stateKey);

    const stateData = JSON.parse(raw) as SlackUserOAuthState;

    // Look up workspace Slack source for clientId/clientSecret
    const slackSource = await db.externalSource.findFirst({
      where: { workspaceId: stateData.workspaceId, ...WORKSPACE_LEVEL, sourceType: 'slack', isActive: true },
    });
    if (!slackSource) {
      return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=slack_not_connected`);
    }

    const creds = JSON.parse(decrypt(slackSource.credentials)) as {
      clientId?: string;
      clientSecret?: string;
    };
    if (!creds.clientId || !creds.clientSecret) {
      return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=missing_client_credentials`);
    }

    const redirectUri = `${getBackendUrl(input)}/api/integrations/slack-user/callback`;

    // Exchange code for token
    const tokenResponse = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: redirectUri,
      }),
    });

    const tokenData = (await tokenResponse.json()) as {
      ok: boolean;
      error?: string;
      authed_user?: {
        id: string;
        access_token: string;
      };
    };

    if (!tokenData.ok || !tokenData.authed_user?.access_token) {
      logger.error(`${TAG} Slack token exchange failed`, { error: tokenData.error });
      return redirect(`${frontendUrl}/${stateData.workspaceId}/support?slackUserError=${encodeURIComponent(tokenData.error || 'token_exchange_failed')}`);
    }

    const { id: slackUserId, access_token: userToken } = tokenData.authed_user;

    // Upsert UserExternalToken
    const encryptedToken = encrypt(userToken);
    await db.userExternalToken.upsert({
      where: {
        userId_provider: {
          userId: stateData.userId,
          provider: 'slack',
        },
      },
      create: {
        userId: stateData.userId,
        workspaceId: stateData.workspaceId,
        provider: 'slack',
        providerUserId: slackUserId,
        encryptedToken,
        connectedAt: new Date(),
      },
      update: {
        providerUserId: slackUserId,
        encryptedToken,
        connectedAt: new Date(),
      },
    });

    logger.info(`${TAG} Slack user token stored`, {
      userId: stateData.userId,
      slackUserId,
    });

    const redirectPath = `/${stateData.workspaceId}/support?slackUserConnected=true`;
    if (stateData.platform === 'electron') {
      return redirect(`${frontendUrl}/launch?path=${encodeURIComponent(redirectPath)}`);
    } else {
      return redirect(`${frontendUrl}${redirectPath}`);
    }
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Error in Slack user OAuth callback`, { error });
    return redirect(`${frontendUrl}/support?slackUserError=callback_failed`);
  }
};

/** Runs the callback in the workspace, and as the user, that started it (both stored in the OAuth state). */
export const callback = controller(api.integrations.slackUser.callback, async (input, reply) => {
  const raw = input.query.state ? await redisService.get(`${OAUTH_STATE_KEY_PREFIX}${input.query.state}`) : null;
  let state: SlackUserOAuthState | null = null;
  try {
    state = raw ? (JSON.parse(raw) as SlackUserOAuthState) : null;
  } catch {
    state = null;
  }
  return inWorkspace(
    ['ExternalSource', 'UserExternalToken', 'User'],
    'slack user oauth callback: connect the Slack user, in the workspace that started it',
    state?.userId && state.workspaceId ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => await callbackInScope(input, reply),
  );
});

/**
 * GET /api/integrations/slack-user/status
 * Returns the current user's Slack connection status.
 */
export const status = controller(api.integrations.slackUser.status, async (input) => {
    try {
      const userId = input.user!.id;
      const token = await db.userExternalToken.findUnique({
        where: { userId_provider: { userId, provider: 'slack' } },
        select: { providerUserId: true, connectedAt: true },
      });

      if (!token) {
        return { connected: false as const };
      }

      return {
        connected: true as const,
        providerUserId: token.providerUserId,
        connectedAt: token.connectedAt.toISOString(),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error checking Slack user status`, { error });
      throw new ContractError(500, { error: 'Failed to check Slack user status' });
    }
  });

/**
 * DELETE /api/integrations/slack-user/disconnect
 * Removes the current user's Slack token.
 */
export const disconnect = controller(api.integrations.slackUser.disconnect, async (input) => {
    try {
      const userId = input.user!.id;
      await db.userExternalToken.deleteMany({
        where: { userId, provider: 'slack' },
      });

      logger.info(`${TAG} Slack user token removed`, { userId });
      return { disconnected: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error disconnecting Slack user`, { error });
      throw new ContractError(500, { error: 'Failed to disconnect Slack user' });
    }
  });

