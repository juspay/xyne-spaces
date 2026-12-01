/**
 * Typed routes (integrations/routes/desk-integration.ts before): no req/res, same answers.
 *
 * Desk integration management — disconnect & reconnect for the email channel
 * connected to a desk (channel). Both endpoints are gated to the desk owner:
 * either the channel creator (`Channel.createdBy`) or the configured email
 * preference owner (`EmailChannelPreference.ownerUserId`).
 *
 * Disconnect:
 *   - soft: ExternalSource.isActive = false, credentials cleared
 *   - best-effort revoke at provider (Google has a public revoke endpoint;
 *     Microsoft delegated tokens have no provider-side revoke API — the user
 *     must revoke from account.microsoft.com if they want to invalidate the
 *     refresh token outside our DB)
 *
 * Reconnect:
 *   - just kicks off the same OAuth flow used for /connect, but with state
 *     carrying { mode: 'reconnect', channelId, expectedEmail }. The shared
 *     OAuth callback handlers detect that flag and update the existing
 *     ExternalSource row instead of creating a new channel/source.
 *   - strict mailbox match enforced in the callback: if the user signs in
 *     with a different email than the desk is bound to, the callback rejects.
 */

import { randomUUID } from 'crypto';
import { db } from '@/database/client';
import { decrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { microsoftDeskService } from '@/services/microsoftDeskService';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { MAILBOX_SOURCE_TYPES } from '@/database/repositories/externalSourceRepository';
import { stopGmailWatchBeforeDeactivation } from '@/services/gmailWatchStopService';
import { extractEmailAddress } from '@/utils/email';
// Reuse the OAuth primitives from the route files that own them — keeps
// connect and reconnect on the exact same scopes, OAuth client config, and
// state store.
import {
  GMAIL_SCOPES,
  createOAuth2Client as createGoogleOAuth2Client,
  getGoogleIntegrationRedirectUri,
  setOAuthState as setGoogleOAuthState,
} from '@/integrations/routes/google-auth';
import { getBackendUrl } from '@/utils/publicUrls';
import { MICROSOFT_OAUTH_SCOPES } from '@/services/microsoftDeskService';
import { api, ChannelRole, DeskType } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';

const TAG = '[DeskIntegration]';

/**
 * Throws on auth failures. The channel creator, the email-channel owner,
 * or a channel admin can manage the integration.
 */
async function assertChannelOwner(channelId: string, userId: string): Promise<void> {
  const channel = await db.channel.findUnique({
    where: { id: channelId },
    select: { id: true, createdBy: true },
  });
  if (!channel) {
    const err = new Error('Channel not found') as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  if (channel.createdBy === userId) return;

  const pref = await db.emailChannelPreference.findUnique({
    where: { channelId },
    select: { ownerUserId: true },
  });
  if (pref?.ownerUserId === userId) return;

  const participant = await db.channelParticipant.findFirst({
    where: { channelId, userId, role: ChannelRole.ADMIN },
    select: { id: true },
  });
  if (participant) return;

  const err = new Error('Forbidden: only the desk owner or admin can manage this integration') as Error & {
    status?: number;
  };
  err.status = 403;
  throw err;
}

async function findActiveSourceForChannel(
  channelId: string,
): Promise<{ id: string; sourceType: string; displayName: string; credentials: string } | null> {
  return db.externalSource.findFirst({
    where: {
      channelId,
      isActive: true,
      sourceType: { in: [...MAILBOX_SOURCE_TYPES] },
      NOT: { OR: [{ name: { startsWith: 'google-dl-sync--' } }, { name: { startsWith: 'microsoft-dl-sync--' } }] },
    },
    select: { id: true, sourceType: true, displayName: true, credentials: true },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * GET /api/integrations/desk/:channelId/dl-member-sync-status
 * Returns the active one-time DL older-email sync, if any.
 */
export const dlMemberSyncStatus = controller(api.integrations.desk.dlMemberSyncStatus, async (input) => {
    const { channelId } = input.params;
    const userId = input.user!.id;

    try {
      await assertChannelOwner(channelId, userId);

      const activeSync = await db.externalSource.findFirst({
        where: {
          channelId,
          name: { contains: 'dl-sync' },
          isActive: true,
        },
        select: {
          displayName: true,
          sourceType: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
      });

      if (!activeSync) {
        return { active: false };
      }

      return {
        active: true,
        memberEmail: activeSync.displayName,
        provider: activeSync.sourceType,
        startedAt: activeSync.updatedAt.toISOString(),
      };
    } catch (error: unknown) {
      if (error instanceof ContractError) throw error;
      const status = (error as { status?: number })?.status ?? 500;
      const message =
        error instanceof Error ? error.message : 'Failed to fetch DL member sync status';
      logger.error(`${TAG} DL member sync status failed`, { channelId, status, error });
      throw new ContractError(status, { error: message });
    }
  });

/**
 * POST /api/integrations/desk/:channelId/disconnect
 * Body: none
 * Soft-disconnects: clears the credentials and flips `isActive = false`.
 */
export const disconnectDesk = controller(api.integrations.desk.disconnect, async (input) => {
    const { channelId } = input.params;
    const userId = input.user!.id;

    try {
      await assertChannelOwner(channelId, userId);

      const source = await findActiveSourceForChannel(channelId);
      if (!source) {
        throw new ContractError(404, { error: 'No active integration found for this channel' });
      }

      // Must run BEFORE the OAuth revoke below, since stop() needs a valid token.
      await stopGmailWatchBeforeDeactivation(source, TAG);

      // Best-effort token revocation at the provider. Don't let a revoke
      // failure block the local disconnect — the source is being marked
      // inactive regardless, and the user can retry if needed.
      try {
        if (source.sourceType === ExternalSourcePlatform.GOOGLE) {
          const creds = JSON.parse(decrypt(source.credentials)) as {
            refreshToken?: string;
            accessToken?: string;
          };
          const tokenToRevoke = creds.refreshToken || creds.accessToken;
          if (tokenToRevoke) {
            const revokeRes = await fetch(
              `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokenToRevoke)}`,
              { method: 'POST' },
            );
            if (!revokeRes.ok) {
              logger.warn(`${TAG} Google revoke returned ${revokeRes.status}`, { sourceId: source.id });
            }
          }
        }
        // Microsoft delegated tokens: no provider revoke endpoint. Document
        // and skip — the user must revoke from account.microsoft.com to
        // invalidate the refresh token outside our DB.
      } catch (err) {
        if (err instanceof ContractError) throw err;
        logger.warn(`${TAG} Best-effort token revoke failed`, err);
      }

      await db.externalSource.update({
        where: { id: source.id },
        data: { isActive: false, credentials: '' },
      });

      logger.info(`${TAG} Disconnected integration`, {
        channelId,
        sourceId: source.id,
        sourceType: source.sourceType,
      });
      return { success: true };
    } catch (error: unknown) {
      if (error instanceof ContractError) throw error;
      const status = (error as { status?: number })?.status ?? 500;
      const message = error instanceof Error ? error.message : 'Failed to disconnect integration';
      logger.error(`${TAG} Disconnect failed`, { channelId, status, message });
      throw new ContractError(status, { error: message });
    }
  });

/**
 * POST /api/integrations/desk/:channelId/reconnect-init
 * Body: none
 * Returns: { authUrl: string }
 * Caller opens authUrl in a new window. The OAuth callback (in
 * google-auth.ts / api/integrations/microsoft.controller.ts) detects the reconnect state and
 * updates the existing ExternalSource row.
 */
export const reconnectInit = controller(api.integrations.desk.reconnectInit, async (input) => {
    const { channelId } = input.params;
    const userId = input.user!.id;
    const workspaceId = input.user!.workspaceId;
    const platform: 'electron' | 'web' =
      (input.body as { platform?: string } | undefined)?.platform === 'electron' ? 'electron' : 'web';

    try {
      await assertChannelOwner(channelId, userId);

      // Use findFirst (not findActiveSourceForChannel) — reconnect should
      // also work when the source is currently inactive (post-disconnect).
      // Scoped to email-family types: app-desk bindings share the channel and
      // are newer, which would be picked instead and carry no email.
      const source = await db.externalSource.findFirst({
        where: {
          channelId,
          sourceType: { in: [...MAILBOX_SOURCE_TYPES] },
          NOT: { OR: [{ name: { startsWith: 'google-dl-sync--' } }, { name: { startsWith: 'microsoft-dl-sync--' } }] },
        },
        select: { id: true, sourceType: true, displayName: true },
        orderBy: { createdAt: 'desc' },
      });
      if (!source) {
        throw new ContractError(404, { error: 'No integration to reconnect for this channel' });
      }

      const expectedEmail = extractEmailAddress(source.displayName);
      if (!expectedEmail) {
        throw new ContractError(409, { error: 'Existing integration has no recorded email' });
      }

      if (source.sourceType === ExternalSourcePlatform.GOOGLE) {
        const state = randomUUID();
        await setGoogleOAuthState(state, {
          mode: 'reconnect',
          channelId,
          expectedEmail,
          workspaceId,
          platform,
          userId,
          timestamp: Date.now(),
        });

        const authUrl = createGoogleOAuth2Client(getGoogleIntegrationRedirectUri(input)).generateAuthUrl({
          access_type: 'offline',
          scope: GMAIL_SCOPES,
          prompt: 'consent',
          // login_hint pre-fills the account picker with the bound email so
          // the user can't accidentally pick the wrong account. The strict
          // email check in the callback is the real enforcement.
          login_hint: expectedEmail,
          state,
        });
        return { authUrl };
      }

      if (source.sourceType === 'microsoft') {
        const oauthClient = microsoftDeskService.getOAuthClient();
        if (!oauthClient) {
          throw new ContractError(503, { error: 'Microsoft OAuth not configured' });
        }
        const state = microsoftDeskService.generateState();
        await microsoftDeskService.storePendingChannel(state, {
          mode: 'reconnect',
          userId,
          channelId,
          expectedEmail,
          workspaceId,
          platform,
        });

        const redirectUri = `${getBackendUrl(input)}/api/integrations/microsoft/callback`;
        const authUrl = oauthClient.authorizeURL({
          redirect_uri: redirectUri,
          scope: MICROSOFT_OAUTH_SCOPES,
          state,
          prompt: 'consent',
          login_hint: expectedEmail,
        } as Record<string, string | string[]>);
        return { authUrl };
      }

      throw new ContractError(400, { error: `Unsupported sourceType for reconnect: ${source.sourceType}` });
    } catch (error: unknown) {
      if (error instanceof ContractError) throw error;
      const status = (error as { status?: number })?.status ?? 500;
      const message =
        error instanceof Error ? error.message : 'Failed to initiate reconnect';
      logger.error(`${TAG} Reconnect init failed`, { channelId, status, message });
      throw new ContractError(status, { error: message });
    }
  });

/**
 * POST /api/integrations/desk/:channelId/dl-member-sync-init
 * Body: { startDate: string, endDate: string, provider: 'google' | 'microsoft', platform?: 'electron' | 'web' }
 * Returns: { authUrl: string }
 * Initiates OAuth to connect a DL member's mailbox for one-time backfill
 * of older distribution list emails.
 */
export const dlMemberSyncInit = controller(api.integrations.desk.dlMemberSyncInit, async (input) => {
    const { channelId } = input.params;
    const userId = input.user!.id;
    const workspaceId = input.user!.workspaceId;
    const { startDate, endDate, provider, platform: rawPlatform } = input.body as {
      startDate?: string;
      endDate?: string;
      provider?: string;
      platform?: string;
    };
    const platform: 'electron' | 'web' = rawPlatform === 'electron' ? 'electron' : 'web';

    try {
      await assertChannelOwner(channelId, userId);

      if (!startDate || !endDate) {
        throw new ContractError(400, { error: 'startDate and endDate are required' });
      }
      if (provider !== 'google' && provider !== 'microsoft') {
        throw new ContractError(400, { error: 'provider must be "google" or "microsoft"' });
      }

      const start = new Date(startDate);
      const end = new Date(endDate);
      if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
        throw new ContractError(400, { error: 'Invalid date range' });
      }
      const daysDiff = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
      if (daysDiff > 365) {
        throw new ContractError(400, { error: 'Date range cannot exceed 365 days' });
      }

      const pref = await db.emailChannelPreference.findUnique({
        where: { channelId },
        select: { deskType: true, dlEmail: true },
      });
      if (!pref || pref.deskType !== DeskType.DL || !pref.dlEmail) {
        throw new ContractError(400, { error: 'Channel is not a DL desk or has no DL email configured' });
      }

      const existingSync = await db.externalSource.findFirst({
        where: {
          channelId,
          name: { contains: 'dl-sync' },
          isActive: true,
        },
      });
      if (existingSync) {
        throw new ContractError(409, { error: 'A member sync is already in progress for this desk' });
      }

      if (provider === 'google') {
        const state = randomUUID();
        await setGoogleOAuthState(state, {
          mode: 'dl-member-sync',
          channelId,
          workspaceId,
          dlEmail: pref.dlEmail,
          startDate,
          endDate,
          userId,
          platform,
          timestamp: Date.now(),
        });

        const authUrl = createGoogleOAuth2Client(getGoogleIntegrationRedirectUri(input)).generateAuthUrl({
          access_type: 'offline',
          scope: GMAIL_SCOPES,
          prompt: 'consent',
          state,
        });
        return { authUrl };
      }

      const oauthClient = microsoftDeskService.getOAuthClient();
      if (!oauthClient) {
        throw new ContractError(503, { error: 'Microsoft OAuth not configured' });
      }
      const state = microsoftDeskService.generateState();
      await microsoftDeskService.storePendingChannel(state, {
        mode: 'dl-member-sync',
        userId,
        workspaceId,
        channelId,
        dlEmail: pref.dlEmail,
        startDate,
        endDate,
        platform,
      });

      const redirectUri = `${getBackendUrl(input)}/api/integrations/microsoft/callback`;
      const authUrl = oauthClient.authorizeURL({
        redirect_uri: redirectUri,
        scope: MICROSOFT_OAUTH_SCOPES,
        state,
        prompt: 'consent',
      } as Record<string, string | string[]>);
      return { authUrl };
    } catch (error: unknown) {
      if (error instanceof ContractError) throw error;
      const status = (error as { status?: number })?.status ?? 500;
      const message =
        error instanceof Error ? error.message : 'Failed to initiate DL member sync';
      logger.error(`${TAG} DL member sync init failed`, { channelId, status, message });
      throw new ContractError(status, { error: message });
    }
  });

