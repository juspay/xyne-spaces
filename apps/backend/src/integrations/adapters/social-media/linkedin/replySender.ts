import crypto from 'crypto';
import { SOCIAL_MEDIA_INTERACTION_TYPES } from '@/integrations/social-media/constants';
import {
  BaseInteractionReplySender,
  InteractionReplyValidationError,
} from '@/integrations/core/baseInteractionReplySender';
import type { InteractionReplyContext } from '@/integrations/core/baseInteractionReplySender';
import type { NormalizedData } from '@/integrations/core/types';
import { EmailType } from '@xyne/shared';
import { createLinkedInComment, LinkedInApiError, parseLinkedInCommentUrn } from './client';
import { LINKEDIN_MAX_COMMENT_LENGTH } from './constants';
import { LinkedInConnectionLostError, linkedInTokenService, parseLinkedInCredentials } from './tokenService';
import { linkedInCommentExternalId } from './transformer';

function toReplyError(error: unknown): never {
  if (error instanceof LinkedInConnectionLostError) throw new InteractionReplyValidationError(error.message);
  if (error instanceof LinkedInApiError && error.status === 429) {
    throw new InteractionReplyValidationError('LinkedIn rate limit reached — try again later');
  }
  if (error instanceof LinkedInApiError && (error.status === 400 || error.status === 403 || error.status === 422)) {
    throw new InteractionReplyValidationError(`LinkedIn rejected the reply: ${error.detail ?? `HTTP ${error.status}`}`);
  }
  throw error;
}

export class LinkedInReplySender extends BaseInteractionReplySender {
  async sendReply(context: InteractionReplyContext): Promise<NormalizedData> {
    const { source, externalThreadId, subject, body, userId, authorName } = context;
    if (body.length > LINKEDIN_MAX_COMMENT_LENGTH) {
      throw new InteractionReplyValidationError(`Reply cannot exceed ${LINKEDIN_MAX_COMMENT_LENGTH} characters`);
    }
    if (!source.isActive || !source.credentials) {
      throw new InteractionReplyValidationError('LinkedIn page is disconnected — reconnect it in desk settings');
    }
    const organizationUrn = source.externalIdentifier ?? parseLinkedInCredentials(source.credentials).organizationUrn;

    // A comment thread is answered under its top-level comment; a mention, on the post itself.
    const comment = parseLinkedInCommentUrn(externalThreadId);
    const posted = await linkedInTokenService
      .withAccessToken(source, (token) =>
        createLinkedInComment(token, {
          actorUrn: organizationUrn,
          targetUrn: externalThreadId,
          objectUrn: comment?.threadUrn ?? externalThreadId,
          text: body,
          ...(comment && { parentCommentUrn: externalThreadId }),
        }),
      )
      .catch(toReplyError);

    return {
      externalId: linkedInCommentExternalId(source.id, posted.id ?? crypto.randomUUID()),
      externalThreadId,
      author: {
        name: authorName,
        externalId: organizationUrn,
      },
      content: body,
      emailData: {
        subject: `Re: ${subject}`,
        from: authorName,
        to: [],
        type: EmailType.REPLY,
        sentByUserId: userId,
      },
      metadata: {
        eventType: SOCIAL_MEDIA_INTERACTION_TYPES.REPLY,
        timestamp: new Date(),
        source: 'social-media',
        isReply: true,
      },
    };
  }
}
