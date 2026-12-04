import type { FacebookWebhookComment, FacebookWebhookMessaging } from '../facebook/types';
import type { InstagramWebhookComment, InstagramWebhookMessaging } from '../instagram/types';

/**
 * Stored (encrypted) on a Facebook/Instagram ExternalSource that was connected through Zernio.
 * The source keeps sourceType 'facebook' | 'instagram' so desk UI, ticketing and reply flows
 * treat it like any other Meta account; its name is `zernio-{accountId}`.
 */
export interface ZernioCredentials {
  provider: 'zernio';
  accountId: string; // Zernio account id; `account.id` in every webhook
  profileId: string; // Zernio profile of the workspace
  platform: 'facebook' | 'instagram';
  platformUserId: string; // Facebook Page id, or Instagram user id
  username?: string;
}

export interface ZernioWebhookAccount {
  id: string;
  accountId?: string;
  platform: string;
  username?: string;
  displayName?: string;
  pageId?: string;
}

export interface ZernioAttachment {
  type?: string;
  originalType?: string;
  url?: string | null;
}

export interface ZernioWebhookMessage {
  id: string;
  conversationId: string;
  platform: string;
  platformMessageId: string;
  direction: 'incoming' | 'outgoing';
  text?: string | null;
  attachments?: ZernioAttachment[];
  sender?: { id?: string; name?: string | null; username?: string | null };
  sentAt?: string;
}

export interface ZernioWebhookComment {
  id: string;
  postId?: string | null;
  platformPostId?: string | null;
  platform: string;
  text?: string | null;
  author?: { id?: string; name?: string | null; username?: string | null; isOwnAccount?: boolean };
  createdAt?: string;
  isReply?: boolean;
  parentCommentId?: string | null;
}

export interface ZernioWebhookMention {
  id: string;
  platform: string;
  type?: string; // 'comment' | 'caption' | 'post' …
  mediaId?: string | null;
  postId?: string | null;
  commentId?: string | null;
  content?: string | null;
  permalink?: string | null;
  authorName?: string | null;
  authorUsername?: string | null;
  publishedAt?: string;
}

export interface ZernioWebhookEvent {
  id: string;
  event: string;
  account?: ZernioWebhookAccount;
  message?: ZernioWebhookMessage;
  comment?: ZernioWebhookComment;
  post?: { platformPostId?: string | null; permalink?: string | null };
  mention?: ZernioWebhookMention;
  editedAt?: string;
  timestamp?: string;
}

/**
 * Where a desk reply to this item goes. Set by the flow and written onto the item's thread id by
 * the transformer, so the reply sender can call Zernio without any lookup.
 */
export type ZernioReplyTarget =
  | { kind: 'comment'; postId: string; commentId: string }
  | { kind: 'mention'; mediaId: string; commentId: string }
  | { kind: 'none'; key: string };

/** A Meta-shaped item (what the Facebook/Instagram transformers already take) plus its reply target. */
export type ZernioItem = (
  | FacebookWebhookMessaging
  | FacebookWebhookComment
  | InstagramWebhookMessaging
  | InstagramWebhookComment
) & { zernioReplyTarget?: ZernioReplyTarget };
