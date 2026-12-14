import { api } from '@xyne/spec';
/**
 * Typed routes (integrations/routes/social-media.ts before): no req/res, same answers.

 */
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { emailFetchQueue } from '@/queues/emailFetchQueue';
import { InteractionReplyValidationError } from '@/integrations/core/baseInteractionReplySender';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { SOCIAL_MEDIA_PLATFORMS } from '@/integrations/social-media/constants';
import { toGooglePlayErrorResponse } from '@/integrations/adapters/social-media/google-play/client';
import { socialMediaService } from '@/integrations/social-media/socialMediaService';
import { emitEmailSent } from '@/automations/triggers/email-sent.trigger';
import {
  authorizeSocialMediaManager,
  canAccessSocialMediaChannel,
} from '@/integrations/routes/social-media/access';
import { teardownXSource } from '@/api/integrations/social-media/x.controller';
import { ContractError, controller } from '@/framework/api';

const TAG = '[SocialMediaRoutes]';

/** Returns undefined when no range was asked for, 'invalid' when one was asked for badly. */
function parseBackfill(
  body: unknown,
): { startDate: Date; endDate: Date } | 'invalid' | undefined {
  const { startDate, endDate } = (body ?? {}) as { startDate?: unknown; endDate?: unknown };
  if (startDate === undefined && endDate === undefined) return undefined;
  if (typeof startDate !== 'string' || typeof endDate !== 'string') return 'invalid';
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 'invalid';
  if (start > end) return 'invalid';
  return { startDate: start, endDate: end };
}

// Meta's data-deletion callback sends signed_request as application/x-www-form-urlencoded

export const replyFromSocialMedia = controller(api.integrations.socialMedia.socialMediaReply, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      const conversation = await db.conversation.findFirst({
        where: { conversationId: input.params.conversationId, workspaceId },
        select: { channelId: true },
      });
      if (
        !conversation ||
        !(await canAccessSocialMediaChannel(
          conversation.channelId,
          input.user!.id,
          workspaceId
        ))
      ) {
        throw new ContractError(404, { error: 'Review conversation not found' });
      }

      const body = typeof input.body?.body === 'string' ? input.body.body : '';
      const interaction = await socialMediaService.reply({
        conversationId: input.params.conversationId,
        workspaceId,
        userId: input.user!.id,
        body,
      });
      void emitEmailSent(interaction.id);
      return { interaction };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof InteractionReplyValidationError) {
        throw new ContractError(400, { error: error.message });
      }
      const googlePlayError = toGooglePlayErrorResponse(error);
      if (googlePlayError) {
        throw new ContractError(googlePlayError.status, { error: googlePlayError.error });
      }
      logger.error(`${TAG} Failed to send review reply`, {
        conversationId: input.params.conversationId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to send reply' });
    }
  });

// POST /:channelId/sync — manual sync trigger for polling sources (Google Play only).
// Instagram and Facebook do NOT use this endpoint — they are webhook-driven. The frontend hides
// the refetch button for those channels so this path is never reached for them.
export const syncSocialMediaDesk = controller(api.integrations.socialMedia.socialMediaSync, async (input, reply) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      if (
        !(await canAccessSocialMediaChannel(input.params.channelId, input.user!.id, workspaceId))
      ) {
        throw new ContractError(404, { error: 'Social media desk not found' });
      }

      const backfill = parseBackfill(input.body);
      if (backfill === 'invalid') {
        throw new ContractError(400, { error: 'startDate and endDate must be ISO dates, start before end' });
      }

      const sources = await db.externalSource.findMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: { in: [...SOCIAL_MEDIA_PLATFORMS] },
          isActive: true,
        },
        select: { id: true },
      });
      if (sources.length === 0) {
        throw new ContractError(404, { error: 'Active social media source not found' });
      }

      if (!emailFetchQueue.isReady) await emailFetchQueue.initialize();
      const job = await emailFetchQueue.getQueue().add('social-media-refetch', {
        sourceIds: sources.map((source) => source.id),
        channelId: input.params.channelId,
        requesterUserId: input.user!.id,
        workspaceId,
        ...(backfill && {
          startDate: backfill.startDate.toISOString(),
          endDate: backfill.endDate.toISOString(),
        }),
      });
      reply.status(202);
      return {
        success: true,
        queued: true,
        jobId: String(job.id),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const googlePlayError = toGooglePlayErrorResponse(error);
      if (googlePlayError) {
        throw new ContractError(googlePlayError.status, { error: googlePlayError.error });
      }
      logger.error(`${TAG} Manual source sync failed`, { error });
      throw new ContractError(500, { error: 'Failed to synchronize review source' });
    }
  });

// POST /:channelId/disconnect — deactivate all sources on a channel
export const disconnectSocialMediaDesk = controller(api.integrations.socialMedia.socialMediaDisconnect, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);
      const result = await db.externalSource.updateMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: { in: [...SOCIAL_MEDIA_PLATFORMS] },
        },
        data: { isActive: false },
      });
      if (result.count === 0) {
        throw new ContractError(404, { error: 'Social media source not found' });
      }

      // App Store .p8 and Play service-account keys are long-lived and not revocable from here,
      // so disconnecting a desk destroys our copy; "Replace key" restores it.
      await db.externalSource.updateMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: { in: [ExternalSourcePlatform.APP_STORE, ExternalSourcePlatform.GOOGLE_PLAY] },
        },
        data: { credentials: '' },
      });

      // X: stop event delivery (X bills per delivered event) and revoke tokens; keep app keys.
      const xSources = await db.externalSource.findMany({
        where: { channelId: input.params.channelId, workspaceId, sourceType: ExternalSourcePlatform.X },
        select: { id: true },
      });
      for (const source of xSources) {
        try {
          await teardownXSource(source.id);
        } catch (error) {
          logger.warn(`${TAG} X teardown failed during desk disconnect`, { sourceId: source.id, error: String(error) });
        }
      }

      return { message: 'Social media desk disconnected', sourceCount: result.count };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to disconnect`, { error });
      throw new ContractError(500, { error: 'Failed to disconnect social media source' });
    }
  });

