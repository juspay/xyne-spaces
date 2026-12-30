import { Prisma } from '@prisma/client';
import type { DbExternalSource } from '@/database/db';
import { joinTextTemplate, type UnreadableString } from '@xyne/spec';
import type { DbEmail as Email } from '@/database/db';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { ActivityType, EmailType, ExternalEntityType } from '@xyne/shared';
import { db } from '@/database/client';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import { externalSourceCore } from '@/integrations/core/core';
import { InteractionReplyValidationError } from '@/integrations/core/baseInteractionReplySender';
import { type IngestionOptions } from '@/integrations/core/types';
import { isSocialMediaPlatform } from './constants';
import { logger } from '@/utils/logger';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { auditDlpEgress, dlpRestoreFor } from '@/services/dlp/customerReply';
import { applyDlpForEgress, dlpEgressOptions } from '@/services/dlp/egress';

export { InteractionReplyValidationError };

const TAG = '[SocialMediaService]';
const SYNC_LOCK_TTL_SECONDS = 30 * 60;

type SocialMediaSource = DbExternalSource & {
  channelId: string;
  workspaceId: string;
  boardId: string | null;
  ownerUserId: string;
};

class SocialMediaService {
  private async getSourceContext(sourceId: string): Promise<SocialMediaSource> {
    const source = await db.externalSource.findUnique({ where: { id: sourceId } });
    if (!source?.isActive || !source.channelId || !source.ownerUserId) {
      throw new Error('Active social media source is not configured');
    }
    return source as SocialMediaSource;
  }

  async syncSource(
    sourceId: string,
    options?: IngestionOptions,
  ): Promise<{ synced: number }> {
    const lock = await acquireLock(`lock:social-media-sync:${sourceId}`, {
      ttlSeconds: SYNC_LOCK_TTL_SECONDS,
    });
    if (!lock) {
      logger.debug(`${TAG} Source sync skipped because another worker owns the lock`, { sourceId });
      return { synced: 0 };
    }

    try {
      const syncStartedAt = new Date();
      const source = await this.getSourceContext(sourceId);
      const adapter = adapterRegistry.getAdapter(source.sourceType);
      const results = await externalSourceCore.ingest(adapter, source.name, undefined, source, options);
      const synced = results.filter((result) => result.action === 'created').length;
      // syncStartedAt is only a correct cursor for a provider whose fetch window is keyed on
      // modification time, as Play's is. A provider paging an immutable sort key cannot always
      // prove it covered its window, so it gets the final say — null means leave the cursor alone.
      if (isSocialMediaPlatform(source.sourceType)) {
        const nextCursor = adapter.resolveNextCursor
          ? adapter.resolveNextCursor(source, syncStartedAt)
          : syncStartedAt.toISOString();
        if (nextCursor) {
          await db.externalSource.update({
            where: { id: source.id },
            data: { lastSyncCursor: nextCursor },
          });
        }
      }
      logger.info(`${TAG} Source synchronized`, {
        sourceId,
        sourceType: source.sourceType,
        interactionCount: results.length,
        newInteractionCount: synced,
      });
      return { synced };
    } finally {
      await releaseLock(lock);
    }
  }

  async reply(params: {
    conversationId: string;
    workspaceId: string;
    userId: string;
    /** Plain, or an UnreadableString (an automation reply using an email's text; its caller checks it is not empty). */
    body: string | UnreadableString;
  }): Promise<Email> {
    const body = typeof params.body === 'string' ? params.body.trim() : params.body;
    if (!body) throw new InteractionReplyValidationError('Reply body is required');

    const inboundEmail = await db.email.findFirst({
      where: {
        conversationId: params.conversationId,
        workspaceId: params.workspaceId,
        type: EmailType.DEFAULT,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!inboundEmail) throw new Error('Conversation not found');

    const externalMessage = await db.externalMessage.findFirst({
      where: {
        workspaceId: params.workspaceId,
        entityType: ExternalEntityType.EMAIL,
        messageId: inboundEmail.id,
      },
    });
    if (!externalMessage) throw new Error('Conversation not found');

    const source = await this.getSourceContext(externalMessage.externalSourceId);
    if (source.workspaceId !== params.workspaceId) throw new Error('Conversation not found');

    const adapter = adapterRegistry.getAdapter(source.sourceType);
    if (!adapter.sendInteractionReply) {
      throw new Error(`Replies are not supported for source type: ${source.sourceType}`);
    }

    const user = await db.user.findUnique({
      where: { id: params.userId },
      select: { name: true },
    });

    // A reply to the customer: a hidden value of this conversation that the sender may see goes out as itself
    // when the workspace allows it (dlp.egressRestore), any other DLP token as its placeholder.
    // An UnreadableString body is sent through sendExternal, which sends placeholders.
    const restore = await dlpRestoreFor(params.workspaceId, 'SOCIAL', params.conversationId, params.userId);
    const outbound =
      typeof body === 'string'
        ? await applyDlpForEgress(body, dlpEgressOptions(params.workspaceId, restore), 'social')
        : null;

    // The reveal log row is written whether or not the provider call succeeds.
    let sent = false;
    let normalizedReply: Awaited<ReturnType<NonNullable<typeof adapter.sendInteractionReply>>>;
    try {
      normalizedReply = await adapter.sendInteractionReply({
        source,
        externalThreadId: inboundEmail.externalThreadId,
        body: outbound ? outbound.text : body,
        userId: params.userId,
        authorName: user?.name ?? source.displayName,
      });
      sent = true;
    } finally {
      await auditDlpEgress(
        { workspaceId: params.workspaceId, actorUserId: params.userId, entityType: 'conversation', entityId: params.conversationId, destination: `social:${source.sourceType}` },
        outbound,
        sent ? 'sent' : 'failed',
        Boolean(restore),
      );
    }

    const [result] = await externalSourceCore.sync(adapter, source.name, normalizedReply, source);
    if (!result?.entityId) throw new Error('Social media reply was not persisted');

    // The reply is stored with its sender's subject prefix ("Re: ", "Developer response to "); the
    // conversation's subject is sealed, so the full subject is composed and written over it.
    const subject = await composeSafe(
      {
        template: joinTextTemplate,
        inputs: {
          parts: [
            typeof normalizedReply.emailData?.subject === 'object' ? { sealed: normalizedReply.emailData.subject } : (normalizedReply.emailData?.subject ?? ''),
            { sealed: inboundEmail.subject },
          ],
        },
        current: null,
      },
      { workspaceId: params.workspaceId },
    );
    // An UnreadableString body was stored empty by the sender: written here, as the subject.
    const unreadableBody = typeof body === 'string' ? {} : { body };
    const interaction =
      subject.unchanged && typeof body === 'string'
        ? await db.email.findUnique({ where: { id: result.entityId } })
        : await db.email.update({
            where: { id: result.entityId },
            data: { ...(subject.unchanged ? {} : { subject: subject.value }), ...unreadableBody },
          });
    if (!interaction) throw new Error('Social media reply was not persisted');

    const ticket = await db.ticket.findFirst({
      where: { conversationId: params.conversationId, workspaceId: params.workspaceId },
      select: { id: true },
    });
    if (ticket) {
      const occurredAt = normalizedReply.metadata.timestamp;
      await db.$transaction([
        db.ticket.updateMany({
          where: { id: ticket.id, firstRespondedAt: null },
          data: { firstRespondedAt: occurredAt },
        }),
        db.ticketActivity.create({
          data: {
            ticketId: ticket.id,
            workspaceId: params.workspaceId,
            channelId: source.channelId,
            updatedBy: params.userId,
            timestamp: occurredAt,
            activityType: ActivityType.EMAIL_SENT,
            value: {
              medium: 'SOCIAL_MEDIA',
              provider: source.sourceType,
              interactionId: interaction.id,
            } satisfies Prisma.InputJsonValue,
          },
        }),
      ]);
    }

    logger.info(`${TAG} Reply sent`, {
      conversationId: params.conversationId,
      sourceType: source.sourceType,
      interactionId: interaction.id,
    });

    return interaction;
  }
}

export const socialMediaService = new SocialMediaService();
