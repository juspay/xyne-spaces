import { derive } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';
import { sourceWorkspaceId } from '@/integrations/core/baseInteractionReplySender';
import { SOCIAL_MEDIA_INTERACTION_TYPES } from '@/integrations/social-media/constants';
import {
  BaseInteractionReplySender,
  InteractionReplyValidationError,
} from '@/integrations/core/baseInteractionReplySender';
import type { InteractionReplyContext } from '@/integrations/core/baseInteractionReplySender';
import type { NormalizedData } from '@/integrations/core/types';
import { EmailType } from '@xyne/shared';
import { googlePlayClient } from './client';
import { GOOGLE_PLAY_MAX_REPLY_LENGTH } from './constants';
import { GOOGLE_PLAY_DEVELOPER_REPLY_SUFFIX } from './transformer';

export class GooglePlayReviewsReplySender extends BaseInteractionReplySender {
  async sendReply(context: InteractionReplyContext): Promise<NormalizedData> {
    const body = context.body;
    // An UnreadableString's length comes as a fact.
    const length =
      typeof body === 'string'
        ? body.length
        : (await readRowFacts('Email', { body }, { body: { textLength: derive.textLength } }, sourceWorkspaceId(context))).body?.textLength ?? 0;
    if (length > GOOGLE_PLAY_MAX_REPLY_LENGTH) {
      throw new InteractionReplyValidationError(
        `Reply cannot exceed ${GOOGLE_PLAY_MAX_REPLY_LENGTH} characters`
      );
    }
    const occurredAt =
      typeof body === 'string'
        ? await googlePlayClient.reply(context.source.id, context.externalThreadId, body)
        : await googlePlayClient.replyUnreadable(context.source.id, context.externalThreadId, body, sourceWorkspaceId(context));
    return {
      externalId: `${context.source.id}:${context.externalThreadId}${GOOGLE_PLAY_DEVELOPER_REPLY_SUFFIX}`,
      externalThreadId: context.externalThreadId,
      author: {
        name: context.authorName,
      },
      // An UnreadableString body is written onto the stored reply by socialMediaService.reply.
      content: typeof context.body === 'string' ? context.body : '',
      emailData: {
        // The review's subject is sealed: socialMediaService.reply composes it after this prefix.
        subject: 'Developer response to ',
        from: context.authorName,
        to: [],
        type: EmailType.REPLY,
        sentByUserId: context.userId,
        updateExisting: true,
      },
      metadata: {
        eventType: SOCIAL_MEDIA_INTERACTION_TYPES.REPLY,
        timestamp: occurredAt,
        source: 'social-media',
        isReply: true,
      },
    };
  }
}
