/**
 * Typed routes (integrations/routes/social-media/facebook.ts before): no req/res, same answers.

 */
import { Prisma } from '@prisma/client';
import { ChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { createMetaDeskTx, addMetaSourcesToChannelTx } from '@/bypassAcl/transactions/metaDesk';
import { decrypt, encrypt } from '@/services/encryptionService';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { buildSupportPath, postOAuthRedirect } from '@/integrations/routes/urlHelpers';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { metaGraphClient } from '@/integrations/adapters/social-media/instagram/metaGraphClient';
import {
  facebookGraphClient,
  FB_DIALOG_URL,
  type FacebookPage,
} from '@/integrations/adapters/social-media/facebook/facebookGraphClient';
import {
  facebookOAuthStateService,
  type FacebookOAuthState,
} from '@/integrations/adapters/social-media/facebook/oauthStateService';
import type { FacebookCredentials } from '@/integrations/adapters/social-media/facebook/types';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { disconnectDeskSourceBySystem } from '@/integrations/core/deskSourceDisconnect';
import { oauthDeskStartSchema, parseOAuthPlatform, validateOAuthDeskSetup } from '@/integrations/routes/social-media/deskSetup';
import { ContractError, type ControllerFn, controller, redirect } from '@/framework/api';
import { asService, inWorkspace } from '@/bypassAcl/base';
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

function redirectToDesk(
  req: UrlRequest,
  state: Pick<FacebookOAuthState, 'workspaceId' | 'channelId' | 'platform'> | undefined,
  outcome: { channelId?: string; error?: string } = {},
) {
  const query = new URLSearchParams(
    outcome.error
      ? { socialMediaError: outcome.error, socialMediaProvider: 'facebook' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'facebook' },
  );
  const path = buildSupportPath(state?.workspaceId, outcome.channelId ?? state?.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, state?.platform ?? 'web'));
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

function toMetaSource(page: FacebookPage, fbUserId: string) {
  const credentials: FacebookCredentials = {
    pageAccessToken: page.access_token,
    pageId: page.id,
    pageName: page.name,
    fbUserId,
  };
  return {
    name: `facebook-${page.id}`,
    displayName: page.name,
    externalIdentifier: page.id,
    encryptedCredentials: encrypt(JSON.stringify(credentials)),
  };
}

// Returns the Pages Meta accepted. A Page that cannot be subscribed would show as connected and
// never create a ticket, so the caller does not connect it.
async function subscribePages(pages: FacebookPage[]): Promise<FacebookPage[]> {
  const subscribed: FacebookPage[] = [];
  for (const page of pages) {
    try {
      await facebookGraphClient.subscribePage(page.access_token, page.id);
      subscribed.push(page);
    } catch {
      logger.error(`${TAG} Webhook subscription FAILED for page ${page.id} — not connecting it`);
    }
  }
  return subscribed;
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
const oauthCallbackInScope: ControllerFn<typeof api.integrations.socialMedia.facebookOAuthCallback, Record<never, never>> = async (input) => {
    const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
    const code = typeof input.query.code === 'string' ? input.query.code : '';
    const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

    const state = await facebookOAuthStateService.consume(stateKey);
    if (!state) {
      return redirectToDesk(input, undefined, { error: 'facebook_invalid_state' });
    }

    // CSRF guard: a session user completing the flow must be the one who started it.
    if (input.user && input.user.id !== state.userId) {
      logger.warn(`${TAG} OAuth callback rejected — session user doesn't match state initiator`);
      return redirectToDesk(input, state, { error: 'facebook_auth_denied' });
    }

    if (errorParam || !code) {
      if (errorParam) logger.warn(`${TAG} User denied Facebook OAuth`, { error: errorParam });
      return redirectToDesk(input, state, {
        error: errorParam ? 'facebook_auth_denied' : 'facebook_connection_failed',
      });
    }

    try {
      const shortLived = await facebookGraphClient.exchangeCodeForToken(code, callbackUri(input));
      const userToken = await facebookGraphClient.getLongLivedUserToken(shortLived);
      const [fbUserId, pages] = await Promise.all([
        facebookGraphClient.getUserId(userToken),
        facebookGraphClient.getPages(userToken),
      ]);

      if (pages.length === 0) {
        return redirectToDesk(input, state, { error: 'facebook_no_pages' });
      }

      // The state lives 10 minutes in Redis; the initiating user may have left the workspace since.
      const initiatingUser = await db.user.findFirst({
        where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
        select: { id: true },
      });
      if (!initiatingUser) {
        return redirectToDesk(input, { ...state, channelId: undefined }, { error: 'facebook_user_removed' });
      }

      if (state.mode === 'reconnect') {
        const page = pages.find(p => p.id === state.expectedPageId);
        if (!page) {
          const stored = await db.externalSource.findFirst({
            where: { id: state.sourceId, workspaceId: state.workspaceId },
            select: { displayName: true },
          });
          return redirectToDesk(input, state, {
            error: `facebook_page_mismatch:${stored?.displayName ?? 'the original Page'}`,
          });
        }
        if ((await subscribePages([page])).length === 0) {
          return redirectToDesk(input, state, { error: 'facebook_subscription_failed' });
        }
        const metaSource = toMetaSource(page, fbUserId);
        const updated = await db.externalSource.updateMany({
          where: {
            id: state.sourceId,
            channelId: state.channelId,
            workspaceId: state.workspaceId,
            sourceType: ExternalSourcePlatform.FACEBOOK,
          },
          data: {
            credentials: metaSource.encryptedCredentials,
            displayName: metaSource.displayName,
            isActive: true,
          },
        });
        // The source was deleted or moved to another desk while the user was logging in.
        if (updated.count === 0) {
          return redirectToDesk(input, state, { error: 'facebook_connection_failed' });
        }
        return redirectToDesk(input, state);
      }

      // ExternalSource.name (`facebook-{pageId}`) is globally unique, so a Page connected
      // anywhere — this desk, another desk, another workspace — is skipped.
      const alreadyConnected = await db.externalSource.findMany({
        where: {
          sourceType: ExternalSourcePlatform.FACEBOOK,
          externalIdentifier: { in: pages.map(p => p.id) },
        },
        select: {
          externalIdentifier: true,
          displayName: true,
          isActive: true,
          workspaceId: true,
          channelId: true,
        },
      });
      const connectedIds = new Set(alreadyConnected.map(s => s.externalIdentifier));
      const newPages = pages.filter(p => !connectedIds.has(p.id));
      if (newPages.length === 0) {
        // A disconnected Page keeps its row on the desk it was connected to, so it can only be
        // reconnected there. Name that desk — but only within this workspace.
        const disconnected = alreadyConnected.find(
          s => !s.isActive && s.workspaceId === state.workspaceId && s.channelId,
        );
        const desk = disconnected?.channelId
          ? await db.channel.findFirst({
              where: { id: disconnected.channelId, workspaceId: state.workspaceId },
              select: { name: true },
            })
          : null;
        return redirectToDesk(input, state, {
          error: desk
            ? `facebook_page_disconnected:"${disconnected?.displayName}" is disconnected on the "${desk.name}" desk`
            : 'facebook_page_already_connected',
        });
      }

      const subscribedPages = await subscribePages(newPages);
      if (subscribedPages.length === 0) {
        return redirectToDesk(input, state, { error: 'facebook_subscription_failed' });
      }
      const metaSources = subscribedPages.map(page => toMetaSource(page, fbUserId));

      if (state.mode === 'add-page' && state.channelId) {
        await addMetaSourcesToChannelTx(
          state.channelId,
          state.workspaceId,
          state.userId,
          state.boardId,
          ExternalSourcePlatform.FACEBOOK,
          metaSources,
        );
        return redirectToDesk(input, state);
      }

      const result = await createMetaDeskTx(
        state,
        ExternalSourcePlatform.FACEBOOK,
        metaSources,
        new Date(),
      );
      return redirectToDesk(input, state, { channelId: result.channelId });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      // Lost a race with another connect for the same Page. A P2002 on any other model
      // (e.g. the channel name was taken meanwhile) is a plain failure.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        error.meta?.modelName === 'ExternalSource'
      ) {
        return redirectToDesk(input, state, { error: 'facebook_page_already_connected' });
      }
      logger.error(`${TAG} Facebook OAuth callback failed`, { error });
      return redirectToDesk(input, state, { error: 'facebook_connection_failed' });
    }
};

/** Runs the callback in the workspace, and as the user, that started it (both stored in the OAuth state). */
export const oauthCallback = controller(api.integrations.socialMedia.facebookOAuthCallback, async (input, reply) => {
  const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
  const state = stateKey ? await facebookOAuthStateService.peek(stateKey) : null;
  return inWorkspace(
    ['ExternalSource', 'Channel', 'ChannelParticipant'],
    'facebook oauth callback: connect the page, in the workspace that started it',
    state ? { userId: state.userId, workspaceId: state.workspaceId } : null,
    async () => await oauthCallbackInScope(input, reply),
  );
});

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
      const findMatching = async () => {
        const sources = await db.externalSource.findMany({
          where: { sourceType: ExternalSourcePlatform.FACEBOOK, NOT: { credentials: '' } },
          select: { id: true, credentials: true, isActive: true },
        });
        return sources.flatMap(source => {
          try {
            const creds = JSON.parse(decrypt(source.credentials)) as FacebookCredentials;
            return creds.fbUserId === payload.user_id
              ? [{ id: source.id, creds, wasActive: source.isActive }]
              : [];
          } catch {
            return [];
          }
        });
      };
      const workspaceIds = await findWorkspacesWhere(
        ['ExternalSource'],
        'facebook data deletion: find the workspaces holding this Facebook user',
        'facebook-data-deletion',
        findMatching,
      );
      let deactivated = 0;
      for (const matchedWorkspaceId of workspaceIds) {
        await asService(
          ['ExternalSource'],
          'facebook data deletion: deactivate this Facebook user\'s sources in the workspace',
          'facebook-data-deletion',
          matchedWorkspaceId,
          async () => {
            const matching = await findMatching();
            if (matching.length > 0) {
              // Active ones one at a time, so only a source this request actually flipped is notified
              // about; the update after it wipes tokens on sources that were already inactive.
              for (const source of matching.filter(source => source.wasActive)) {
                await disconnectDeskSourceBySystem(source.id, { clearCredentials: true });
              }
              await db.externalSource.updateMany({
                where: { id: { in: matching.map(source => source.id) } },
                data: { isActive: false, credentials: '' },
              });
              // Best-effort, as on disconnect: stop Meta delivering events for these Pages.
              for (const { creds } of matching) {
                try {
                  await facebookGraphClient.unsubscribePage(creds.pageAccessToken, creds.pageId);
                } catch (unsubErr) {
                  if (unsubErr instanceof ContractError) throw unsubErr;
                  logger.warn(`${TAG} Failed to remove Page webhook subscription (non-fatal)`, { error: unsubErr });
                }
              }
            }
            deactivated += matching.length;
          },
        );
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

