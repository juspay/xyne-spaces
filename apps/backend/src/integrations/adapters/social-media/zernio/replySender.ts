import { EmailType } from '@xyne/shared';
import {
  BaseInteractionReplySender,
  type InteractionReplyContext,
  InteractionReplyValidationError,
} from '@/integrations/core/baseInteractionReplySender';
import { ExternalSourcePlatform, type NormalizedData } from '@/integrations/core/types';
import { SOCIAL_MEDIA_INTERACTION_TYPES } from '@/integrations/social-media/constants';
import { FACEBOOK_HUMAN_AGENT_WINDOW_MS, FACEBOOK_MAX_REPLY_LENGTH } from '../facebook/constants';
import { INSTAGRAM_MAX_REPLY_LENGTH } from '../instagram/constants';
import { getLastInboundAt, META_REPLY_WINDOW_MS } from '../shared/metaDmThread';
import { ZernioApiError, zernioClient } from './client';
import { decodeZernioThread } from './threadIds';
import { parseZernioCredentials } from './credentials';

export { parseZernioCredentials };

/** A Zernio/Meta refusal the agent can act on, instead of a bare 500. */
function toReplyError(error: unknown, platformName: string): never {
  if (error instanceof ZernioApiError && error.status !== undefined && error.status < 500) {
    if (error.status === 401 || error.status === 403) {
      throw new InteractionReplyValidationError(
        `${platformName} reply failed: the Zernio connection was refused. Ask an admin to check the Zernio API key and that the account is still connected in Zernio.`,
      );
    }
    const detail = error.platformMessage ?? error.message;
    throw new InteractionReplyValidationError(`${platformName} did not accept the reply (${detail})`);
  }
  throw error;
}

/** Replies for Facebook/Instagram sources connected through Zernio. */
export class ZernioReplySender extends BaseInteractionReplySender {
  async sendReply(context: InteractionReplyContext): Promise<NormalizedData> {
    const { source, externalThreadId, subject, body, userId, authorName } = context;
    const isFacebook = source.sourceType === ExternalSourcePlatform.FACEBOOK;
    const platformName = isFacebook ? 'Facebook' : 'Instagram';

    if (isFacebook ? body.length > FACEBOOK_MAX_REPLY_LENGTH : Buffer.byteLength(body, 'utf8') > INSTAGRAM_MAX_REPLY_LENGTH) {
      throw new InteractionReplyValidationError(
        isFacebook
          ? `Reply exceeds Facebook ${FACEBOOK_MAX_REPLY_LENGTH}-character limit`
          : `Reply exceeds Instagram ${INSTAGRAM_MAX_REPLY_LENGTH}-byte limit`,
      );
    }
    if (!source.channelId) {
      throw new InteractionReplyValidationError(`${platformName} account is not bound to a channel`);
    }
    const credentials = parseZernioCredentials(source.credentials);
    if (!credentials) {
      throw new InteractionReplyValidationError(`${platformName} account is disconnected — please reconnect`);
    }
    const { accountId } = credentials;

    const handle = credentials.username || source.displayName;
    const fromName = isFacebook ? handle || authorName : handle ? `@${handle}` : authorName;
    const reply = (externalId: string): NormalizedData => ({
      externalId,
      externalThreadId,
      author: { name: fromName },
      content: body,
      emailData: {
        subject: `Re: ${subject}`,
        from: fromName,
        to: [],
        type: EmailType.REPLY,
        sentByUserId: userId,
        skipBlockingCheck: true,
      },
      metadata: {
        eventType: SOCIAL_MEDIA_INTERACTION_TYPES.REPLY,
        timestamp: new Date(),
        source: 'social-media',
        isReply: true,
      },
    });

    const target = decodeZernioThread(externalThreadId);
    if (target?.kind === 'comment') {
      const result = await zernioClient
        .replyToComment({ accountId, postId: target.postId, commentId: target.commentId, message: body })
        .catch((error: unknown) => toReplyError(error, platformName));
      return reply(`${source.id}:comment-reply:${result.commentId}`);
    }
    if (target?.kind === 'mention') {
      const result = await zernioClient
        .replyToMention({ accountId, mediaId: target.mediaId, commentId: target.commentId, message: body })
        .catch((error: unknown) => toReplyError(error, platformName));
      return reply(`${source.id}:mention-reply:${result.id}`);
    }
    if (target?.kind === 'none') {
      throw new InteractionReplyValidationError(
        `Can't reply to this mention from the desk — please respond directly on ${platformName}`,
      );
    }

    // DM. Within 24h of the customer's last message it is a standard reply. Facebook then allows
    // Meta's Human Agent tag up to 7 days, as the Meta adapter does; Instagram stays at 24h.
    const lastInboundAt = await getLastInboundAt(source.id, externalThreadId);
    if (!lastInboundAt) {
      throw new InteractionReplyValidationError('No inbound message found for this thread');
    }
    const sinceLastInbound = Date.now() - lastInboundAt.getTime();
    const limit = isFacebook ? FACEBOOK_HUMAN_AGENT_WINDOW_MS : META_REPLY_WINDOW_MS;
    if (sinceLastInbound > limit) {
      throw new InteractionReplyValidationError(
        `${platformName} reply window expired — you can only reply within ${isFacebook ? '7 days' : '24 hours'} of the last inbound message`,
      );
    }

    // externalThreadId is "{senderId}:{windowStart}"; Zernio takes the platform's participant id
    // as the conversation id.
    const conversationId = externalThreadId.split(':')[0];
    const result = await zernioClient
      .sendMessage({
        accountId,
        conversationId,
        message: body,
        humanAgent: isFacebook && sinceLastInbound > META_REPLY_WINDOW_MS,
      })
      .catch((error: unknown) => toReplyError(error, platformName));
    // Same externalId shape as an inbound message, so the echo (if any) dedupes against it.
    return reply(`${source.id}:${result.messageId}`);
  }
}
