/**
 * Typed routes (integrations/routes/social-media/instagram.ts before): no req/res, same answers.

 */
import { Prisma } from '@prisma/client';
import { api, ChannelType } from '@xyne/shared';
import { db } from '@/database/client';
import { createMetaDeskTx, addMetaSourcesToChannelTx } from '@/bypassAcl/transactions/metaDesk';
import { decrypt, encrypt } from '@/services/encryptionService';
import { getBackendUrl, getFrontendUrl, type UrlRequest } from '@/utils/publicUrls';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { buildSupportPath, postOAuthRedirect } from '@/integrations/routes/urlHelpers';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { META_MESSAGING_PLATFORMS } from '@/integrations/social-media/constants';
import { metaGraphClient } from '@/integrations/adapters/social-media/instagram/metaGraphClient';
import { instagramOAuthStateService } from '@/integrations/adapters/social-media/instagram/oauthStateService';
import type { InstagramCredentials } from '@/integrations/adapters/social-media/instagram/types';
import { authorizeSocialMediaManager, canAccessSocialMediaChannel } from '@/integrations/routes/social-media/access';
import { oauthDeskStartSchema, parseOAuthPlatform, validateOAuthDeskSetup } from '@/integrations/routes/social-media/deskSetup';
import { disconnectDeskSourceBySystem } from '@/integrations/core/deskSourceDisconnect';
import { ContractError, controller, redirect } from '@/framework/api';
import { deskUsesZernio, isActiveOnZernio, isZernioConnectEnabled, isZernioSourceName, startZernioConnect } from './zernio.controller';
import { html } from '@/framework/api';

const TAG = '[InstagramRoutes]';

const IG_AUTH_BASE = 'https://www.instagram.com';

function callbackUri(req: UrlRequest): string {
  return config.META_IG_REDIRECT_URI || `${getBackendUrl(req)}/api/integrations/social-media/instagram/oauth/callback`;
}

function redirectToDesk(
  req: UrlRequest,
  params: {
    workspaceId?: string;
    channelId?: string;
    platform?: 'web' | 'electron';
    error?: string;
  },
) {
  const query = new URLSearchParams(
    params.error
      ? { socialMediaError: params.error, socialMediaProvider: 'instagram' }
      : { socialMediaOAuth: 'success', socialMediaProvider: 'instagram' },
  );
  const path = buildSupportPath(params.workspaceId, params.channelId, query);
  return redirect(postOAuthRedirect(getFrontendUrl(req), path, params.platform ?? 'web'));
}

// POST /instagram/oauth/start
// Initiates Instagram Business Login with instagram_business_basic,instagram_business_manage_messages
export const oauthStart = controller(api.integrations.socialMedia.instagramOAuthStart, async (input) => {
    try {
      const parsed = oauthDeskStartSchema.safeParse(input.body);
      if (!parsed.success) {
        logger.warn(`${TAG} Validation failed`, { issues: parsed.error.issues, body: input.body });
        throw new ContractError(400, { error: 'Valid channel name and project are required' });
      }

      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const setup = parsed.data;

      await validateOAuthDeskSetup(setup, workspaceId);

      if (isZernioConnectEnabled()) {
        return {
          authorizationUrl: await startZernioConnect(input, {
            provider: 'instagram',
            userId,
            workspaceId,
            channelName: setup.name,
            projectId: setup.projectId,
            boardId: setup.boardId,
            assigneeUserGroupId: setup.assigneeUserGroupId,
            visibility: setup.visibility.toUpperCase() as 'PUBLIC' | 'PRIVATE',
            platform: setup.platform,
          }),
        };
      }

      const { state, codeChallenge } = await instagramOAuthStateService.create({
        userId,
        workspaceId,
        channelName: setup.name,
        projectId: setup.projectId,
        boardId: setup.boardId,
        assigneeUserGroupId: setup.assigneeUserGroupId,
        visibility: setup.visibility.toUpperCase() as 'PUBLIC' | 'PRIVATE',
        platform: setup.platform,
      });

      const params = new URLSearchParams({
        client_id: config.META_IG_APP_ID || config.META_APP_ID,
        redirect_uri: callbackUri(input),
        scope: 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
        response_type: 'code',
        state,
        enable_fb_login: '0',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      return { authorizationUrl: `${IG_AUTH_BASE}/oauth/authorize?${params.toString()}` };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Instagram OAuth`, { error });
      throw new ContractError(500, { error: 'Failed to start Instagram authorization' });
    }
  });

// POST /:channelId/instagram/reconnect
// Re-initiates Instagram Login for an existing (disconnected) Instagram channel.
// Looks up the channel's existing settings so the user doesn't have to re-enter them.
export const reconnectInstagramDesk = controller(api.integrations.socialMedia.instagramDeskReconnect, async (input) => {
    try {
      const { channelId } = input.params;
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const platform = parseOAuthPlatform(input.body);

      await authorizeSocialMediaManager(channelId, userId, workspaceId);

      const [channel, pref, existingSource] = await Promise.all([
        db.channel.findFirst({
          where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
          select: { id: true, name: true, projectId: true, visibility: true },
        }),
        db.emailChannelPreference.findUnique({
          where: { channelId },
          select: { boardId: true, assigneeUserGroupId: true },
        }),
        db.externalSource.findFirst({
          where: { channelId, workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
          select: { id: true, name: true, externalIdentifier: true },
        }),
      ]);

      if (!channel || !channel.projectId || !existingSource) {
        throw new ContractError(404, { error: 'Instagram desk configuration not found' });
      }

      if (isZernioSourceName(existingSource.name)) {
        if (!existingSource.externalIdentifier) {
          throw new ContractError(404, { error: 'Instagram desk configuration not found' });
        }
        return {
          authorizationUrl: await startZernioConnect(input, {
            provider: 'instagram',
            mode: 'reconnect',
            userId,
            workspaceId,
            channelId,
            sourceId: existingSource.id,
            expectedPlatformId: existingSource.externalIdentifier,
            channelName: channel.name,
            projectId: channel.projectId,
            boardId: pref?.boardId ?? undefined,
            assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
            visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
            platform,
          }),
        };
      }

      const { state, codeChallenge } = await instagramOAuthStateService.create({
        mode: 'reconnect',
        userId,
        workspaceId,
        channelId,
        channelName: channel.name,
        projectId: channel.projectId,
        boardId: pref?.boardId ?? undefined,
        assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
        visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
        platform,
        // Lock reconnect to the originally-connected IG account, same pattern as
        // Google's expectedEmail — prevents a different account silently overwriting credentials.
        expectedIgUserId: existingSource?.externalIdentifier ?? undefined,
      });

      const params = new URLSearchParams({
        client_id: config.META_IG_APP_ID || config.META_APP_ID,
        redirect_uri: callbackUri(input),
        scope: 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
        response_type: 'code',
        state,
        enable_fb_login: '0',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      return { authorizationUrl: `${IG_AUTH_BASE}/oauth/authorize?${params.toString()}` };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Instagram reconnect`, { error });
      throw new ContractError(500, { error: 'Failed to start Instagram reconnect' });
    }
  });

// POST /:channelId/instagram/add-account
// Adds another Instagram account to an existing channel (multi-account support).
// Re-uses the same OAuth flow; callback creates only ExternalSource (no new Channel row).
export const addInstagramAccount = controller(api.integrations.socialMedia.instagramAddAccount, async (input) => {
    try {
      const { channelId } = input.params;
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const platform = parseOAuthPlatform(input.body);

      await authorizeSocialMediaManager(channelId, userId, workspaceId);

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

      if (!channel || !channel.projectId) {
        throw new ContractError(404, { error: 'Instagram desk configuration not found' });
      }

      if (await deskUsesZernio(channelId, workspaceId, ExternalSourcePlatform.INSTAGRAM)) {
        return {
          authorizationUrl: await startZernioConnect(input, {
            provider: 'instagram',
            mode: 'add',
            userId,
            workspaceId,
            channelId,
            channelName: channel.name,
            projectId: channel.projectId,
            boardId: pref?.boardId ?? undefined,
            assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
            visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
            platform,
          }),
        };
      }

      const { state, codeChallenge } = await instagramOAuthStateService.create({
        mode: 'add-account',
        userId,
        workspaceId,
        channelId,
        channelName: channel.name,
        projectId: channel.projectId,
        boardId: pref?.boardId ?? undefined,
        assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
        visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
        platform,
      });

      const params = new URLSearchParams({
        client_id: config.META_IG_APP_ID || config.META_APP_ID,
        redirect_uri: callbackUri(input),
        scope: 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
        response_type: 'code',
        state,
        enable_fb_login: '0',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      return { authorizationUrl: `${IG_AUTH_BASE}/oauth/authorize?${params.toString()}` };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Instagram add-account OAuth`, { error });
      throw new ContractError(500, { error: 'Failed to start Instagram authorization' });
    }
  });

// GET /instagram/oauth/callback
// Instagram redirects here after user grants permissions
export const oauthCallback = controller(api.integrations.socialMedia.instagramOAuthCallback, async (input) => {
    const stateKey = typeof input.query.state === 'string' ? input.query.state : '';
    const code = typeof input.query.code === 'string' ? input.query.code : '';
    const errorParam = typeof input.query.error === 'string' ? input.query.error : '';

    const state = await instagramOAuthStateService.consume(stateKey);
    if (!state) {
      // Redirect with error instead of a blank 400 page so the UI can show a proper message.
      return redirectToDesk(input, { error: 'instagram_invalid_state' });
    }

    // CSRF guard: if this request carries a session user, verify it's the same person who
    // started the OAuth flow. Prevents an attacker from tricking a victim into completing
    // an OAuth flow that attaches their IG account to the attacker's workspace.
    if (input.user && input.user.id !== state.userId) {
      logger.warn(`${TAG} OAuth callback rejected — session user doesn't match state initiator`, {
        sessionUserId: input.user.id,
        stateUserId: state.userId,
      });
      return redirectToDesk(input, {
        workspaceId: state.workspaceId,
        channelId: state.channelId,
        platform: state.platform,
        error: 'instagram_auth_denied',
      });
    }

    if (!code && !errorParam) {
      return redirectToDesk(input, {
        workspaceId: state.workspaceId,
        channelId: state.channelId,
        platform: state.platform,
        error: 'instagram_connection_failed',
      });
    }

    if (errorParam) {
      logger.warn(`${TAG} User denied Instagram OAuth`, { error: errorParam });
      return redirectToDesk(input, {
        workspaceId: state.workspaceId,
        channelId: state.channelId,
        platform: state.platform,
        error: 'instagram_auth_denied',
      });
    }

    try {
      // Exchange code for short-lived IG User token (1 hour)
      const shortLived = await metaGraphClient.exchangeCodeForToken(
        code,
        callbackUri(input),
        state.codeVerifier,
      );

      // Exchange short-lived for long-lived IG User token (60 days)
      const longLived = await metaGraphClient.getLongLivedToken(shortLived.access_token);
      const expiresAt = Date.now() + longLived.expires_in * 1000;

      // Fetch IGSID + username.
      // igUserId = igsid = `id` from GET /me (app-scoped). This is what we store and what
      // webhook entry.id should match for the subscription created by subscribeToWebhook.
      const { igUserId, igsid, username: igUsername } = await metaGraphClient.getMe(longLived.access_token);
      logger.info(`${TAG} OAuth callback: connected Instagram account @${igUsername}`, { igUserId, igsid });

      const credentials: InstagramCredentials = {
        accessToken: longLived.access_token,
        igUserId,  // IGSID (= igsid) — source name, externalIdentifier, B2 filter, API calls
        igsid,
        username: igUsername,
        expiresAt,
      };
      const encryptedCredentials = encrypt(JSON.stringify(credentials));
      const sourceName = `instagram-${igUserId}`;
      const metaSource = {
        name: sourceName,
        displayName: igUsername,
        externalIdentifier: igUserId,
        encryptedCredentials,
      };

      // Revalidate that the user who initiated OAuth still belongs to the workspace.
      // The state was consumed from Redis (10-min TTL) — in that window the user
      // could have been removed. Without this check, stale state creates DB rows
      // (channel, channelParticipant, emailChannelPreference) owned by a ghost userId.
      const initiatingUser = await db.user.findFirst({
        where: { id: state.userId, workspaceId: state.workspaceId, leftAt: null },
        select: { id: true },
      });
      if (!initiatingUser) {
        logger.warn(`${TAG} OAuth callback rejected — initiating user no longer in workspace`, {
          userId: state.userId,
          workspaceId: state.workspaceId,
        });
        return redirectToDesk(input, {
          workspaceId: state.workspaceId,
          platform: state.platform,
          error: 'instagram_user_removed',
        });
      }

      // ── Reconnect: validate account match BEFORE any side effects ───────────
      // Check mismatch here so subscribeToWebhook is never called for a wrong account.
      if (state.mode === 'reconnect' && state.channelId) {
        if (state.expectedIgUserId && state.expectedIgUserId !== igUserId) {
          logger.warn(`${TAG} Reconnect rejected: account mismatch. Expected=${state.expectedIgUserId}, got igUserId=${igUserId}`);
          const storedSource = await db.externalSource.findFirst({
            where: { channelId: state.channelId, workspaceId: state.workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
            select: { displayName: true },
          });
          const expectedHandle = storedSource?.displayName ? `@${storedSource.displayName}` : 'the original account';
          return redirectToDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
            error: `instagram_account_mismatch:${expectedHandle}`,
          });
        }
        // Connected meanwhile through Zernio on another desk: one account feeds one desk.
        if (await isActiveOnZernio(ExternalSourcePlatform.INSTAGRAM, igUserId)) {
          return redirectToDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
            error: 'instagram_account_already_connected',
          });
        }
      }

      // Subscribe to webhooks so Meta delivers DMs to our endpoint.
      // subscribeToWebhook uses igsid (app-scoped) — the only ID accepted by POST /{id}/subscribed_apps.
      // Non-fatal — we still complete OAuth — but log at error so failures are visible.
      try {
        await metaGraphClient.subscribeToWebhook(longLived.access_token, igsid);
        logger.info(`${TAG} Webhook subscription verified`, { igsid, igUserId });
      } catch (webhookErr) {
        if (webhookErr instanceof ContractError) throw webhookErr;
        logger.error(
          `${TAG} Webhook subscription FAILED for igsid=${igsid} — DMs will not create tickets until re-connected`,
          { error: webhookErr },
        );
      }

      // ── Reconnect: update credentials on the existing source ──────────────
      if (state.mode === 'reconnect' && state.channelId) {
        if (state.sourceId) {
          // Per-source reconnect: update only the specific ExternalSource row.
          // updateMany would affect ALL Instagram sources on the channel and trigger a
          // P2002 unique constraint violation on `name` for multi-account channels.
          await db.externalSource.update({
            where: { id: state.sourceId },
            data: {
              credentials: encryptedCredentials,
              externalIdentifier: igUserId,
              name: sourceName,
              displayName: igUsername || undefined,
              isActive: true,
            },
          });
        } else {
          // Legacy channel-level reconnect (single-account channels only).
          const updated = await db.externalSource.updateMany({
            where: {
              channelId: state.channelId,
              workspaceId: state.workspaceId,
              sourceType: ExternalSourcePlatform.INSTAGRAM,
            },
            data: {
              credentials: encryptedCredentials,
              externalIdentifier: igUserId,
              name: sourceName,
              displayName: igUsername || undefined,
              isActive: true,
            },
          });
          // The source was deleted or moved to another desk while the user was logging in.
          if (updated.count === 0) {
            return redirectToDesk(input, {
              workspaceId: state.workspaceId,
              channelId: state.channelId,
              platform: state.platform,
              error: 'instagram_connection_failed',
            });
          }
        }
        return redirectToDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
        });
      }

      // ── Add-account: connect a second IG account to the existing channel ──
      if (state.mode === 'add-account' && state.channelId) {
        const existingSource = await db.externalSource.findFirst({
          where: {
            sourceType: ExternalSourcePlatform.INSTAGRAM,
            externalIdentifier: igUserId,
            // Also an account connected (active) through Zernio, in any workspace.
            OR: [{ workspaceId: state.workspaceId }, { name: { startsWith: 'zernio-' }, isActive: true }],
          },
          select: { id: true },
        });
        if (existingSource) {
          return redirectToDesk(input, {
            workspaceId: state.workspaceId,
            channelId: state.channelId,
            platform: state.platform,
            error: 'instagram_account_already_connected',
          });
        }
        await addMetaSourcesToChannelTx(
          state.channelId,
          state.workspaceId,
          state.userId,
          state.boardId,
          ExternalSourcePlatform.INSTAGRAM,
          [metaSource],
        );
        return redirectToDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
        });
      }

      // ── New connection: check for duplicates then create channel + source ──
      const existingSource = await db.externalSource.findFirst({
        where: {
          sourceType: ExternalSourcePlatform.INSTAGRAM,
          externalIdentifier: igUserId,
          // Also an account connected (active) through Zernio, in any workspace.
          OR: [{ workspaceId: state.workspaceId }, { name: { startsWith: 'zernio-' }, isActive: true }],
        },
        select: { id: true },
      });
      if (existingSource) {
        return redirectToDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_account_already_connected',
        });
      }

      const result = await createMetaDeskTx(state, ExternalSourcePlatform.INSTAGRAM, [metaSource], new Date());

      return redirectToDesk(input, {
        workspaceId: state.workspaceId,
        channelId: result.channelId,
        platform: state.platform,
      });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      // P2002 on externalSource.name means another workspace already connected this IG account.
      // The name column is globally unique (`instagram-{igUserId}`), not workspace-scoped.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        logger.warn(`${TAG} Instagram account already connected in another workspace`, {
          target: error.meta?.target,
        });
        return redirectToDesk(input, {
          workspaceId: state.workspaceId,
          channelId: state.channelId,
          platform: state.platform,
          error: 'instagram_account_already_connected',
        });
      }
      logger.error(`${TAG} Instagram OAuth callback failed`, { error });
      return redirectToDesk(input, {
        workspaceId: state.workspaceId,
        channelId: state.channelId,
        platform: state.platform,
        error: 'instagram_connection_failed',
      });
    }
  });

// GET /instagram/data-deletion-status?code=... (also served as /facebook/data-deletion-status)
// Public page Meta's App Review will load after POSTing to /instagram/data-deletion.
// Returns a minimal HTML confirmation so the reviewer sees a real response.
export const dataDeletionStatus = controller(api.integrations.socialMedia.facebookDataDeletionStatus, async (input) => {
  const code = input.query.code ?? '';
  return html(
    `<!DOCTYPE html><html><head><title>Data Deletion Status</title></head><body>` +
      `<h1>Data Deletion Request</h1>` +
      `<p>Your data deletion request has been received and processed.</p>` +
      (code ? `<p>Confirmation code: <strong>${code.replace(/[^a-zA-Z0-9-]/g, '')}</strong></p>` : '') +
      `</body></html>`,
  );
});

/** `integrations.socialMedia.instagramDataDeletionStatus`: the same as `dataDeletionStatus`. */
export const instagramDataDeletionStatus = controller(api.integrations.socialMedia.instagramDataDeletionStatus, (input, reply) => dataDeletionStatus.fn(input, reply));

// POST /:channelId/instagram/:sourceId/disconnect
// Disconnects a single Instagram account (by sourceId) from the channel.
// Mirrors the Google Play per-app disconnect pattern.
export const disconnectInstagramAccount = controller(api.integrations.socialMedia.instagramAccountDisconnect, async (input) => {
    try {
      const { channelId, sourceId } = input.params;
      const workspaceId = input.user!.workspaceId!;

      await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

      const source = await db.externalSource.findFirst({
        where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
        select: { credentials: true },
      });
      if (!source) {
        throw new ContractError(404, { error: 'Instagram source not found' });
      }

      await db.externalSource.update({
        where: { id: sourceId },
        data: { isActive: false, credentials: '' },
      });

      if (source.credentials) {
        try {
          const creds = JSON.parse(decrypt(source.credentials)) as InstagramCredentials;
          const igsidForUnsub = creds.igsid ?? creds.igUserId;
          await metaGraphClient.unsubscribeFromWebhook(creds.accessToken, igsidForUnsub);
          logger.info(`${TAG} Removed Meta webhook subscription for igsid=${igsidForUnsub}`);
        } catch (unsubErr) {
          if (unsubErr instanceof ContractError) throw unsubErr;
          logger.warn(`${TAG} Failed to remove Meta webhook subscription (non-fatal)`, { error: unsubErr });
        }
      }

      return { message: 'Instagram account disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to disconnect Instagram account`, {
        channelId: input.params.channelId,
        sourceId: input.params.sourceId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to disconnect Instagram account' });
    }
  });

// POST /:channelId/instagram/:sourceId/reconnect
// Re-enables a previously disconnected Instagram account.
export const reconnectInstagramAccount = controller(api.integrations.socialMedia.instagramAccountReconnect, async (input) => {
    try {
      const { channelId, sourceId } = input.params;
      const workspaceId = input.user!.workspaceId!;
      const platform = parseOAuthPlatform(input.body);

      await authorizeSocialMediaManager(channelId, input.user!.id, workspaceId);

      const [channel, pref, source] = await Promise.all([
        db.channel.findFirst({
          where: { id: channelId, workspaceId, type: ChannelType.SOCIAL_MEDIA },
          select: { id: true, name: true, projectId: true, visibility: true },
        }),
        db.emailChannelPreference.findUnique({
          where: { channelId },
          select: { boardId: true, assigneeUserGroupId: true },
        }),
        db.externalSource.findFirst({
          where: { id: sourceId, channelId, workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
          select: { name: true, externalIdentifier: true, displayName: true },
        }),
      ]);

      if (!channel || !channel.projectId || !source?.externalIdentifier) {
        throw new ContractError(404, { error: 'Instagram desk configuration not found' });
      }

      if (isZernioSourceName(source.name)) {
        return {
          authorizationUrl: await startZernioConnect(input, {
            provider: 'instagram',
            mode: 'reconnect',
            userId: input.user!.id,
            workspaceId,
            channelId,
            sourceId,
            expectedPlatformId: source.externalIdentifier,
            channelName: channel.name,
            projectId: channel.projectId,
            boardId: pref?.boardId ?? undefined,
            assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
            visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
            platform,
          }),
        };
      }

      const { state, codeChallenge } = await instagramOAuthStateService.create({
        mode: 'reconnect',
        userId: input.user!.id,
        workspaceId,
        channelId,
        sourceId,  // bind the exact source being reconnected so callback updates only it
        channelName: channel.name,
        projectId: channel.projectId,
        boardId: pref?.boardId ?? undefined,
        assigneeUserGroupId: pref?.assigneeUserGroupId ?? undefined,
        visibility: channel.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
        platform,
        expectedIgUserId: source.externalIdentifier,
      });

      const params = new URLSearchParams({
        client_id: config.META_IG_APP_ID || config.META_APP_ID,
        redirect_uri: callbackUri(input),
        scope: 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments',
        response_type: 'code',
        state,
        enable_fb_login: '0',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      return { authorizationUrl: `${IG_AUTH_BASE}/oauth/authorize?${params.toString()}` };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to start Instagram per-source reconnect`, { error });
      throw new ContractError(500, { error: 'Failed to start Instagram reconnect' });
    }
  });

// POST /:channelId/instagram/disconnect
export const disconnectInstagramDesk = controller(api.integrations.socialMedia.instagramDeskDisconnect, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      // Read credentials BEFORE clearing them so we can tell Meta to stop delivering events.
      const existingForDisconnect = await db.externalSource.findFirst({
        where: { channelId: input.params.channelId, workspaceId, sourceType: ExternalSourcePlatform.INSTAGRAM },
        select: { credentials: true },
      });

      const result = await db.externalSource.updateMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.INSTAGRAM,
        },
        data: { isActive: false, credentials: '' },
      });
      if (result.count === 0) {
        throw new ContractError(404, { error: 'Instagram source not found' });
      }

      // Best-effort: remove the app's Meta-side webhook subscription so Meta stops
      // delivering events for this account. Non-fatal — local disconnect already complete.
      if (existingForDisconnect?.credentials) {
        try {
          const creds = JSON.parse(decrypt(existingForDisconnect.credentials)) as InstagramCredentials;
          const igsidForUnsub = creds.igsid ?? creds.igUserId;
          await metaGraphClient.unsubscribeFromWebhook(creds.accessToken, igsidForUnsub);
          logger.info(`${TAG} Removed Meta webhook subscription for igsid=${igsidForUnsub}`);
        } catch (unsubErr) {
          if (unsubErr instanceof ContractError) throw unsubErr;
          logger.warn(`${TAG} Failed to remove Meta webhook subscription (non-fatal)`, { error: unsubErr });
        }
      }

      return { message: 'Instagram account disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to disconnect Instagram`, {
        channelId: input.params.channelId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to disconnect Instagram account' });
    }
  });

// POST /instagram/data-deletion
// Required by Meta App Review — called when a user requests data deletion.
// Meta signs the body with HMAC-SHA256 using the app secret.
export const handleInstagramDataDeletion = controller(api.integrations.socialMedia.instagramDataDeletion, async (input) => {
    try {
      const signedRequest = typeof input.body?.signed_request === 'string'
        ? input.body.signed_request
        : '';
      if (!signedRequest) {
        throw new ContractError(400, { error: 'signed_request is required' });
      }

      // Verify the HMAC-SHA256 signature before trusting the payload.
      // Fail closed: reject immediately if no app secret is configured — an empty
      // secret would let any attacker compute a passing HMAC.
      const appSecret = config.META_IG_APP_SECRET || config.META_APP_SECRET;
      if (!appSecret) {
        throw new ContractError(500, { error: 'Server misconfiguration: app secret not set' });
      }
      const payload = metaGraphClient.verifySignedRequest(signedRequest, appSecret);
      if (!payload) {
        throw new ContractError(401, { error: 'Invalid signed_request signature' });
      }

      // For Instagram Business Login, user_id in the signed_request is the real IG user ID.
      // Require it — without it we cannot identify whose data to delete.
      const igUserId = payload.user_id;
      if (!igUserId) {
        logger.warn(`${TAG} Data deletion request missing user_id — rejecting`, { payload });
        throw new ContractError(400, { error: 'signed_request payload missing user_id' });
      }

      logger.info(`${TAG} Data deletion request received`, { igUserId });

      if (igUserId) {
        // externalIdentifier stores igUserId directly (set at channel creation) — no decryption needed.
        const active = await db.externalSource.findMany({
          where: {
            sourceType: ExternalSourcePlatform.INSTAGRAM,
            externalIdentifier: igUserId,
            isActive: true,
          },
          select: { id: true },
        });
        // One at a time, so only a source this request actually flipped is notified about.
        let deactivated = 0;
        for (const { id } of active) {
          if (await disconnectDeskSourceBySystem(id, { clearCredentials: true })) deactivated++;
        }
        logger.info(`${TAG} Deactivated ${deactivated} source(s) for igUserId=${igUserId}`);
      }

      const confirmationCode = `xyne-del-${Date.now()}`;
      return {
        url: `${getBackendUrl(input)}/api/integrations/social-media/instagram/data-deletion-status?code=${confirmationCode}`,
        confirmation_code: confirmationCode,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Data deletion callback failed`, { error });
      throw new ContractError(500, { error: 'Data deletion request failed' });
    }
  });

// GET /:channelId/customer-history?conversationId=xxx
// Returns previous tickets from the same Instagram/Facebook customer (identified by IGSID/PSID) in this channel.
export const customerHistory = controller(api.integrations.socialMedia.socialMediaCustomerHistory, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      const { channelId } = input.params;
      const conversationId = typeof input.query.conversationId === 'string' ? input.query.conversationId : '';

      if (!conversationId) {
        throw new ContractError(400, { error: 'conversationId is required' });
      }

      if (!(await canAccessSocialMediaChannel(channelId, input.user!.id, workspaceId))) {
        throw new ContractError(403, { error: 'Access denied' });
      }

      // A desk can hold several accounts; the conversation's own message picks the right one.
      const sources = await db.externalSource.findMany({
        where: { channelId, workspaceId, sourceType: { in: [...META_MESSAGING_PLATFORMS] }, isActive: true },
        select: { id: true },
      });
      if (sources.length === 0) {
        return { igsid: null, tickets: [] };
      }

      const emails = await db.email.findMany({ where: { conversationId }, select: { id: true } });
      const emailIds = emails.map(e => e.id);

      const extMsg = emailIds.length > 0
        ? await db.externalMessage.findFirst({
            where: {
              externalSourceId: { in: sources.map(s => s.id) },
              entityType: 'EMAIL',
              direction: 'INCOMING',
              entityId: { in: emailIds },
            },
            select: { externalThreadId: true, externalSourceId: true },
          })
        : null;

      if (!extMsg) { return { igsid: null, tickets: [] }; }

      // Only DM threads are keyed by the customer ("{igsid}:{windowStart}"). Comment and mention
      // threads are keyed by the comment/post, so their prefix would match every such thread.
      if (/^(comment|post|media|mention):/.test(extMsg.externalThreadId)) {
        return { igsid: null, tickets: [] };
      }
      const igsid = extMsg.externalThreadId.split(':')[0];
      if (!igsid) { return { igsid: null, tickets: [] }; }

      const relatedExtMsgs = await db.externalMessage.findMany({
        where: {
          externalSourceId: extMsg.externalSourceId,
          externalThreadId: { startsWith: `${igsid}:` },
          direction: 'INCOMING',
          entityType: 'EMAIL',
        },
        distinct: ['externalThreadId'],
        select: { entityId: true },
      });

      const relatedEmailIds = relatedExtMsgs
        .map(m => m.entityId)
        .filter((id): id is string => !!id && !emailIds.includes(id));

      const relatedConversationIds = [
        ...new Set(
          (relatedEmailIds.length > 0
            ? await db.email.findMany({ where: { id: { in: relatedEmailIds } }, select: { conversationId: true } })
            : []
          ).map(e => e.conversationId).filter((id): id is string => !!id && id !== conversationId),
        ),
      ];

      if (relatedConversationIds.length === 0) { return { igsid, tickets: [] }; }

      const tickets = await db.ticket.findMany({
        where: { conversationId: { in: relatedConversationIds }, channelId },
        select: { id: true, xyneId: true, title: true, stageName: true, createdAt: true, conversationId: true },
        orderBy: { createdAt: 'desc' },
        take: 20,
      });

      return { igsid, tickets };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to fetch customer history`, { error });
      throw new ContractError(500, { error: 'Failed to fetch customer history' });
    }
  });

