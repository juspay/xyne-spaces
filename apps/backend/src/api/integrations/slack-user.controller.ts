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
import { decrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { getBackendUrl } from '@/utils/publicUrls';
import { ContractError, controller, redirect } from '@/framework/api';
import {
  handleSlackUserOAuthCallbackInStateWorkspace,
  SLACK_USER_OAUTH_STATE_KEY_PREFIX as OAUTH_STATE_KEY_PREFIX,
  type SlackUserOAuthState,
} from '@/bypassAcl/apiRouteServices';


const TAG = '[SlackUserAuth]';

const OAUTH_STATE_TTL_SECONDS = 60 * 60; // 1 hour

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
export const callback = controller(api.integrations.slackUser.callback, async (input) => await handleSlackUserOAuthCallbackInStateWorkspace(input));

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

