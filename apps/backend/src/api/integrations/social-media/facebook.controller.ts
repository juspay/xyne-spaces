/**
 * Typed routes (integrations/routes/social-media/facebook.ts before): no req/res, same answers.

 */
import { ChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { decrypt } from '@/services/encryptionService';
import { getBackendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { metaGraphClient } from '@/integrations/adapters/social-media/instagram/metaGraphClient';
import { facebookGraphClient, FB_DIALOG_URL } from '@/integrations/adapters/social-media/facebook/facebookGraphClient';
import { facebookOAuthStateService } from '@/integrations/adapters/social-media/facebook/oauthStateService';
import type { FacebookCredentials } from '@/integrations/adapters/social-media/facebook/types';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { oauthDeskStartSchema, parseOAuthPlatform, validateOAuthDeskSetup } from '@/integrations/routes/social-media/deskSetup';
import { ContractError, controller } from '@/framework/api';
import { deactivateFacebookUserSourcesInWorkspace, findFacebookSourcesByFbUser, handleFacebookOAuthCallbackInStateWorkspace } from '@/bypassAcl/apiRouteServices';
import { findWorkspacesWhere } from '@/bypassAcl/tenantUtils';


const TAG = '[FacebookRoutes]';

const FB_SCOPES = [
  'pages_show_list',
  'pages_messaging',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_read_user_content',
  'pages_manage_engagement',
].join(',');

function callbackUri(req: UrlRequest): string {
  return `${getBackendUrl(req)}/api/integrations/social-media/facebook/oauth/callback`;
}

function authorizationUrl(req: UrlRequest, state: string): string {
  const params = new URLSearchParams({
    client_id: config.META_APP_ID,
    redirect_uri: callbackUri(req),
    scope: FB_SCOPES,
    response_type: 'code',
    state,
  });
  return `${FB_DIALOG_URL}?${params.toString()}`;
}

/** Channel settings for an existing Facebook desk, reused as OAuth state for add-page / reconnect. */
async function existingDeskState(channelId: string, workspaceId: string) {
  const [channel, pref] = await Promise.all([
    db.channel.findFirst({
      where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
      select: { id: true, name: true, projectId: true, visibility: true },
    }),
    db.emailChannelPreference.findUnique({
      where: { channelId },
      select: { boardId: true, assigneeUserGroupId: true },
    }),
  ]);
  if (!channel?.projectId) return null;
  return {
    channelId,
    channelName: channel.name,
    projectId: channel.projectId,
    boardId: pref?.boardId ?? undefined,
    assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
    visibility: channel.visibility === 'PRIVATE' ? ('PRIVATE' as const) : ('PUBLIC' as const),
  };
}

// POST /facebook/oauth/start
export const oauthStart = controller(api.integrations.socialMedia.facebookOAuthStart, async (input) => {
    try {
      const parsed = oauthDeskStartSchema.safeParse(input.body);
      if (!parsed.success) {
        throw new ContractError(400, { error: 'Valid channel name and project are required' });
      }

      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const setup = parsed.data;

      await validateOAuthDeskSetup(setup, workspaceId);

      const { state } = await facebookOAuthStateService.create({
        userId,
        workspaceId,
        channelName: setup.name,
        projectId: setup.projectId,
        boardId: setup.boardId,
        assigneeUserGroupId: setup.assigneeUserGroupId,
        visibility: setup.visibility.toUpperCase() as 'PUBLIC' | 'PRIVATE',
        platform: setup.platform,
      });

      return { authorizationUrl: authorizationUrl(input, state) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Facebook OAuth`, { error });
      throw new ContractError(500, { error: 'Failed to start Facebook authorization' });
    }
  });

// POST /:channelId/facebook/add-page
// Connects further Pages to an existing Facebook desk; the callback creates only ExternalSource rows.
export const addFacebookPage = controller(api.integrations.socialMedia.facebookAddPage, async (input) => {
    try {
      const { channelId } = input.params;
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const platform = parseOAuthPlatform(input.body);

      await authorizeSocialMediaManager(channelId, userId, workspaceId);

      const desk = await existingDeskState(channelId, workspaceId);
      if (!desk) {
        throw new ContractError(404, { error: 'Facebook desk configuration not found' });
      }

      const { state } = await facebookOAuthStateService.create({
        mode: 'add-page',
        userId,
        workspaceId,
        platform,
        ...desk,
      });
      return { authorizationUrl: authorizationUrl(input, state) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Facebook add-page OAuth`, { error });
      throw new ContractError(500, { error: 'Failed to start Facebook authorization' });
    }
  });

// POST /:channelId/facebook/:sourceId/reconnect
export const reconnectFacebookPage = controller(api.integrations.socialMedia.facebookPageReconnect, async (input) => {
    try {
      const { channelId, sourceId } = input.params;
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const platform = parseOAuthPlatform(input.body);

      await authorizeSocialMediaManager(channelId, userId, workspaceId);

      const [desk, source] = await Promise.all([
        existingDeskState(channelId, workspaceId),
        db.externalSource.findFirst({
          where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.FACEBOOK },
          select: { externalIdentifier: true },
        }),
      ]);
      if (!desk || !source?.externalIdentifier) {
        throw new ContractError(404, { error: 'Facebook desk configuration not found' });
      }

      const { state } = await facebookOAuthStateService.create({
        mode: 'reconnect',
        userId,
        workspaceId,
        platform,
        sourceId,
        // Lock reconnect to the originally-connected Page so another Page cannot overwrite it.
        expectedPageId: source.externalIdentifier,
        ...desk,
      });
      return { authorizationUrl: authorizationUrl(input, state) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Facebook reconnect`, { error });
      throw new ContractError(500, { error: 'Failed to start Facebook reconnect' });
    }
  });

// GET /facebook/oauth/callback
export const oauthCallback = controller(api.integrations.socialMedia.facebookOAuthCallback, async (input) => await handleFacebookOAuthCallbackInStateWorkspace(input));

// POST /:channelId/facebook/:sourceId/disconnect
export const disconnectFacebookPage = controller(api.integrations.socialMedia.facebookPageDisconnect, async (input) => {
    try {
      const { channelId, sourceId } = input.params;
      const workspaceId = input.user!.workspaceId!;

      await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

      const source = await db.externalSource.findFirst({
        where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.FACEBOOK },
        select: { credentials: true },
      });
      if (!source) {
        throw new ContractError(404, { error: 'Facebook Page not found' });
      }

      await db.externalSource.update({
        where: { id: sourceId },
        data: { isActive: false, credentials: '' },
      });

      // Best-effort: stop Meta delivering events for this Page. The local disconnect is already done.
      if (source.credentials) {
        try {
          const creds = JSON.parse(decrypt(source.credentials)) as FacebookCredentials;
          await facebookGraphClient.unsubscribePage(creds.pageAccessToken, creds.pageId);
        } catch (unsubErr) {
          if (unsubErr instanceof ContractError) throw unsubErr;
          logger.warn(`${TAG} Failed to remove Page webhook subscription (non-fatal)`, { error: unsubErr });
        }
      }

      return { message: 'Facebook Page disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to disconnect Facebook Page`, {
        channelId: input.params.channelId,
        sourceId: input.params.sourceId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to disconnect Facebook Page' });
    }
  });

// POST /facebook/data-deletion
// Meta's data-deletion callback for Facebook Login: signed_request carries the app-scoped user id.
export const handleFacebookDataDeletion = controller(api.integrations.socialMedia.facebookDataDeletion, async (input) => {
    try {
      const signedRequest = typeof input.body?.signed_request === 'string' ? input.body.signed_request : '';
      if (!signedRequest) {
        throw new ContractError(400, { error: 'signed_request is required' });
      }
      if (!config.META_APP_SECRET) {
        throw new ContractError(500, { error: 'Server misconfiguration: app secret not set' });
      }
      const payload = metaGraphClient.verifySignedRequest(signedRequest, config.META_APP_SECRET);
      if (!payload) {
        throw new ContractError(401, { error: 'Invalid signed_request signature' });
      }
      if (!payload.user_id) {
        throw new ContractError(400, { error: 'signed_request payload missing user_id' });
      }

      // fbUserId lives inside the encrypted credentials, so match by decrypting every source
      // that still holds a token, including ones already deactivated. Nothing ties the request to
      // a tenant, so the match runs one workspace at a time, and the work for what it finds runs
      // as the service in that workspace.
      const fbUserId = payload.user_id;
      const findMatching = async () => await findFacebookSourcesByFbUser(fbUserId);
      const workspaceIds = await findWorkspacesWhere(
        ['ExternalSource'],
        'facebook data deletion: find the workspaces holding this Facebook user',
        'facebook-data-deletion',
        findMatching,
      );
      let deactivated = 0;
      for (const matchedWorkspaceId of workspaceIds) {
        deactivated += await deactivateFacebookUserSourcesInWorkspace(matchedWorkspaceId, fbUserId);
      }
      logger.info(`${TAG} Data deletion: deactivated ${deactivated} source(s)`);

      const confirmationCode = `xyne-del-${Date.now()}`;
      return {
        url: `${getBackendUrl(input)}/api/integrations/social-media/facebook/data-deletion-status?code=${confirmationCode}`,
        confirmation_code: confirmationCode,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Data deletion callback failed`, { error });
      throw new ContractError(500, { error: 'Data deletion request failed' });
    }
  });

