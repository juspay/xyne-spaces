import type { ExternalSource } from '@prisma/client';
import { BaseFlow } from '@/integrations/core/baseFlow';
import { ExternalSourcePlatform, type IngestionOptions } from '@/integrations/core/types';
import { logger } from '@/utils/logger';
import { FACEBOOK_TEXTLESS_COMMENT, FACEBOOK_UNKNOWN_AUTHOR } from '../facebook/constants';
import type { FacebookWebhookComment, FacebookWebhookMessaging } from '../facebook/types';
import type { InstagramWebhookComment, InstagramWebhookMessaging } from '../instagram/types';
import type { MetaDmAttachment } from '../shared/metaDmAttachments';
import type {
  ZernioAttachment,
  ZernioItem,
  ZernioWebhookComment,
  ZernioWebhookEvent,
  ZernioWebhookMention,
  ZernioWebhookMessage,
} from './types';
import { pollZernioAccount, type PollWindow } from './poller';
import { parseZernioCredentials } from './credentials';

const TAG = '[ZernioFlow]';

// Shown when Zernio does not say who wrote an Instagram mention (it never has so far).
export const INSTAGRAM_UNKNOWN_AUTHOR = 'Instagram user';
const INSTAGRAM_TEXTLESS_COMMENT = '[Comment without text — open Instagram to view]';

export const zernioSourceName = (accountId: string): string => `zernio-${accountId}`;

const toMs = (iso: string | undefined | null): number => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : Date.now();
};

function toMetaAttachments(attachments: ZernioAttachment[] | undefined): MetaDmAttachment[] {
  return (attachments ?? []).map((attachment) => ({
    type: attachment.type ?? attachment.originalType ?? 'file',
    // No url: disappearing photos and similar. metaDmBody still tells the agent something came.
    ...(attachment.url && { payload: { url: attachment.url } }),
  }));
}

// Scheduled poll: resume from the last poll, re-reading a little before it in case Zernio
// wrote a conversation a moment late. A first poll reaches back a day, never before the account
// was connected. A Fetch from the desk without a range reads the last week.
const POLL_OVERLAP_MS = 5 * 60 * 1000;
const FIRST_POLL_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const MANUAL_FETCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function zernioPollWindow(source: ExternalSource, options: IngestionOptions | undefined, now: Date): PollWindow {
  if (options?.backfill) return { start: options.backfill.startDate, end: options.backfill.endDate };
  if (options?.ignoreSyncCursor) return { start: new Date(now.getTime() - MANUAL_FETCH_WINDOW_MS), end: now };
  const cursor = source.lastSyncCursor ? Date.parse(source.lastSyncCursor) : Number.NaN;
  const start = Number.isFinite(cursor) ? cursor - POLL_OVERLAP_MS : now.getTime() - FIRST_POLL_LOOKBACK_MS;
  return { start: new Date(Math.max(start, source.createdAt.getTime())), end: now };
}

/**
 * Turns Zernio events into the items the Facebook/Instagram transformers already take, so the
 * ticketing rules (threads, 24h windows, subjects, custom fields) stay in one place. Events
 * come pushed (webhook) or pulled (the poller, run on a schedule and by the desk's Fetch);
 * both carry Meta's own ids, so an item seen both ways is stored once.
 */
export class ZernioFlow extends BaseFlow {
  // Per source: whether the poll that just ran may move lastSyncCursor (read by resolveNextCursor).
  private advanceCursor = new Map<string, boolean>();

  async preprocess(rawPayload: unknown, source?: ExternalSource, options?: IngestionOptions): Promise<ZernioItem[]> {
    if (!source) return [];
    const platform = source.sourceType;
    if (platform !== ExternalSourcePlatform.FACEBOOK && platform !== ExternalSourcePlatform.INSTAGRAM) {
      logger.warn(`${TAG} Source is not a Facebook/Instagram source`, { sourceId: source.id, platform });
      return [];
    }
    if (rawPayload !== undefined) return this.mapEvent(rawPayload as ZernioWebhookEvent, source);

    // No payload: a scheduled poll or a Fetch from the desk.
    const credentials = parseZernioCredentials(source.credentials);
    if (!credentials) {
      logger.warn(`${TAG} Source has no Zernio credentials; nothing to poll`, { sourceId: source.id });
      return [];
    }
    const isScheduled = !options?.backfill && !options?.ignoreSyncCursor;
    const window = zernioPollWindow(source, options, new Date());
    const { events, complete } = await pollZernioAccount(credentials, source.id, window, { allPosts: !isScheduled });
    // Only a scheduled poll that read its whole window moves the cursor.
    this.advanceCursor.set(source.id, isScheduled && complete);
    logger.info(`${TAG} Polled`, { sourceId: source.id, events: events.length, complete });
    return events.flatMap((event) => this.mapEvent(event, source));
  }

  /** Null means "leave the cursor where it is". */
  resolveNextCursor(source: ExternalSource, syncStartedAt: Date): string | null {
    const advance = this.advanceCursor.get(source.id);
    this.advanceCursor.delete(source.id);
    return advance ? syncStartedAt.toISOString() : null;
  }

  private mapEvent(event: ZernioWebhookEvent, source: ExternalSource): ZernioItem[] {
    const isFacebook = source.sourceType === ExternalSourcePlatform.FACEBOOK;
    const ownId = source.externalIdentifier ?? '';
    switch (event.event) {
      case 'message.received':
      case 'message.edited': {
        const item = event.message && this.mapMessage(event.message, ownId, isFacebook, event.event === 'message.edited');
        return item ? [item] : [];
      }
      case 'comment.received': {
        const item = event.comment && this.mapComment(event.comment, isFacebook);
        return item ? [item] : [];
      }
      case 'mention.received': {
        const item = event.mention && this.mapMention(event.mention, isFacebook, ownId);
        return item ? [item] : [];
      }
      default:
        // message.sent / delivered / read and the rest carry nothing a ticket needs.
        return [];
    }
  }

  private mapMessage(
    message: ZernioWebhookMessage,
    ownId: string,
    isFacebook: boolean,
    isEdit: boolean,
  ): ZernioItem | null {
    const senderId = message.sender?.id;
    if (message.direction !== 'incoming' || !senderId || !message.platformMessageId) return null;
    if (senderId === ownId) return null;

    const timestamp = toMs(message.sentAt);
    const attachments = toMetaAttachments(message.attachments);
    const base = {
      recipient: { id: ownId },
      timestamp,
      ...(isEdit && { isContentUpdate: true }),
    };
    logger.info(`${TAG} Incoming DM`, { platformMessageId: message.platformMessageId, isEdit });

    if (isFacebook) {
      const item: FacebookWebhookMessaging = {
        ...base,
        sender: { id: senderId, ...(message.sender?.name && { name: message.sender.name }) },
        message: {
          mid: message.platformMessageId,
          ...(message.text && { text: message.text }),
          ...(attachments.length > 0 && { attachments }),
        },
      };
      return item;
    }
    const username = message.sender?.username ?? message.sender?.name;
    const item: InstagramWebhookMessaging = {
      ...base,
      sender: { id: senderId, ...(username && { username }) },
      message: {
        mid: message.platformMessageId,
        ...(message.text && { text: message.text }),
        ...(attachments.length > 0 && {
          attachments: attachments.map((a) => ({ type: a.type, payload: { url: a.payload?.url ?? '' } })),
        }),
      },
    };
    return item;
  }

  private mapComment(comment: ZernioWebhookComment, isFacebook: boolean): ZernioItem | null {
    // The account's own comments are the desk's replies coming back.
    if (comment.author?.isOwnAccount) return null;
    const postId = comment.platformPostId ?? undefined;
    if (!comment.id || !postId) return null;

    // A reply joins its parent comment's ticket, as on the Meta adapters.
    const threadCommentId = comment.isReply && comment.parentCommentId ? comment.parentCommentId : comment.id;
    const zernioReplyTarget = { kind: 'comment' as const, postId, commentId: threadCommentId };
    const timestamp = toMs(comment.createdAt);
    logger.info(`${TAG} Incoming comment`, { commentId: comment.id, isReply: !!comment.isReply });

    if (isFacebook) {
      const item: FacebookWebhookComment & { zernioReplyTarget: typeof zernioReplyTarget } = {
        type: 'comment',
        senderName: comment.author?.name ?? comment.author?.id ?? FACEBOOK_UNKNOWN_AUTHOR,
        senderId: comment.author?.id ?? '',
        text: comment.text || FACEBOOK_TEXTLESS_COMMENT,
        commentId: threadCommentId,
        rawCommentId: comment.id,
        postId,
        // Same fallback the Meta adapter uses when Graph has no permalink: the post itself.
        permalink: `https://www.facebook.com/${postId}`,
        timestamp,
        zernioReplyTarget,
      };
      return item;
    }
    const item: InstagramWebhookComment & { zernioReplyTarget: typeof zernioReplyTarget } = {
      type: 'comment',
      senderUsername: comment.author?.username ?? comment.author?.name ?? comment.author?.id ?? 'unknown',
      senderId: comment.author?.id ?? '',
      text: comment.text || INSTAGRAM_TEXTLESS_COMMENT,
      commentId: threadCommentId,
      rawCommentId: comment.id,
      mediaId: postId,
      timestamp,
      zernioReplyTarget,
    };
    return item;
  }

  private mapMention(mention: ZernioWebhookMention, isFacebook: boolean, ownId: string): ZernioItem | null {
    const timestamp = toMs(mention.publishedAt);
    const text = mention.content ?? '';
    logger.info(`${TAG} Incoming mention`, { mentionId: mention.id, type: mention.type });

    if (isFacebook) {
      const postId = mention.postId ?? undefined;
      const key = mention.commentId ?? postId;
      if (!key) return null;
      // A comment on the Page's own post also arrives as comment.received, which threads it
      // correctly; taking the mention too would open a second ticket (as the Meta adapter skips).
      if (mention.commentId && ownId && postId?.startsWith(`${ownId}_`)) return null;
      // Zernio's mention-reply API is Instagram-only, but a mention made in a comment is answered
      // like any comment (tested). A mention in a post itself has no comment to answer.
      const zernioReplyTarget =
        postId && mention.commentId
          ? { kind: 'comment' as const, postId, commentId: mention.commentId }
          : { kind: 'none' as const, key };
      const item: FacebookWebhookComment & { zernioReplyTarget: typeof zernioReplyTarget } = {
        type: 'mention',
        senderName: mention.authorName ?? FACEBOOK_UNKNOWN_AUTHOR,
        senderId: '',
        text,
        ...(mention.commentId && { commentId: mention.commentId, rawCommentId: mention.commentId }),
        postId,
        ...(mention.permalink && { permalink: mention.permalink }),
        timestamp,
        zernioReplyTarget,
      };
      return item;
    }

    const mediaId = mention.mediaId ?? undefined;
    if (!mediaId && !mention.commentId) return null;
    const zernioReplyTarget =
      mediaId && mention.commentId
        ? { kind: 'mention' as const, mediaId, commentId: mention.commentId }
        : { kind: 'none' as const, key: mention.commentId ?? mediaId ?? mention.id };
    const item: InstagramWebhookComment & { zernioReplyTarget: typeof zernioReplyTarget } = {
      type: 'mention',
      senderUsername: mention.authorUsername ?? mention.authorName ?? INSTAGRAM_UNKNOWN_AUTHOR,
      senderId: '',
      text,
      ...(mention.commentId && { commentId: mention.commentId, rawCommentId: mention.commentId }),
      ...(mediaId && { mediaId }),
      timestamp,
      zernioReplyTarget,
    };
    return item;
  }

  getSourceNameFromDB(payload: unknown): string | undefined {
    const accountId = (payload as ZernioWebhookEvent | undefined)?.account?.id;
    return accountId ? zernioSourceName(accountId) : undefined;
  }
}
