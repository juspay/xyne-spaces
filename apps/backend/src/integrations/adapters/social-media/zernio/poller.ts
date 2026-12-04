import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import {
  ZernioApiError,
  zernioClient,
  type ZernioApiComment,
  type ZernioApiConversation,
  type ZernioApiMention,
  type ZernioApiMessage,
  type ZernioApiPost,
} from './client';
import type { ZernioCredentials, ZernioWebhookEvent } from './types';

const TAG = '[ZernioPoller]';

// Bounds per poll, so one busy account cannot use up the workspace's 60 requests a minute.
const MAX_CONVERSATION_PAGES = 5;
const MAX_MESSAGE_PAGES = 4;
const MAX_COMMENT_PAGES = 3;
const MAX_MENTION_PAGES = 4;

// Zernio caches comment lists for up to 10 minutes, so a post whose comment count moved is
// re-read on every poll for a while: a list read before the cache refreshed would miss the new
// comment, and the count alone would never trigger another read.
const COMMENTED_POST_RECHECK_MS = 15 * 60 * 1000;
const POST_STATE_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface PollWindow {
  start: Date;
  end: Date;
}

export interface PollResult {
  events: ZernioWebhookEvent[];
  /** False when the read stopped early (rate limit, page cap); the cursor must not move. */
  complete: boolean;
}

const inWindow = (iso: string | undefined | null, window: PollWindow): boolean => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) && ms >= window.start.getTime() && ms <= window.end.getTime();
};
const before = (iso: string | undefined | null, date: Date): boolean => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) && ms < date.getTime();
};

/**
 * Reads what changed on one Zernio account inside `window` and returns it in the shape of
 * Zernio's webhook events, so ZernioFlow maps polled and pushed items the same way. Ids match
 * the webhook's (Meta's message/comment ids), so an item seen both ways is stored once.
 */
export async function pollZernioAccount(
  credentials: ZernioCredentials,
  sourceId: string,
  window: PollWindow,
  options: { allPosts?: boolean } = {},
): Promise<PollResult> {
  const account = { id: credentials.accountId, platform: credentials.platform };
  const events: ZernioWebhookEvent[] = [];
  let complete = true;

  const steps: Array<[string, () => Promise<boolean>]> = [
    ['messages', () => pollMessages(credentials, account, window, events)],
    ['comments', () => pollComments(credentials, account, sourceId, window, events, options.allPosts ?? false)],
    ['mentions', () => pollMentions(credentials, account, window, events)],
  ];
  for (const [name, step] of steps) {
    try {
      if (!(await step())) complete = false;
    } catch (error) {
      complete = false;
      if (error instanceof ZernioApiError && error.status === 429) {
        logger.warn(`${TAG} Rate-limited by Zernio while reading ${name}; keeping what was read`, { sourceId });
        break;
      }
      // One kind failing (e.g. mentions unsupported for the account) must not lose the others.
      logger.error(`${TAG} Failed to read ${name}`, { sourceId, status: (error as ZernioApiError)?.status, error });
    }
  }
  return { events, complete };
}

async function pollMessages(
  credentials: ZernioCredentials,
  account: ZernioWebhookEvent['account'],
  window: PollWindow,
  events: ZernioWebhookEvent[],
): Promise<boolean> {
  const conversations: ZernioApiConversation[] = [];
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_CONVERSATION_PAGES) return false;
    const result = await zernioClient.listConversations({
      accountId: credentials.accountId,
      updatedSince: window.start.toISOString(),
      cursor,
    });
    conversations.push(...result.data);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }

  let complete = true;
  for (const conversation of conversations) {
    let messageCursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page === MAX_MESSAGE_PAGES) {
        complete = false;
        break;
      }
      const result = await zernioClient.listMessages({
        accountId: credentials.accountId,
        conversationId: conversation.id,
        cursor: messageCursor,
      });
      for (const message of result.messages) {
        if (message.direction !== 'incoming' || message.isDeleted || !inWindow(message.createdAt, window)) continue;
        events.push(toMessageEvent(message, conversation, account));
      }
      const oldest = result.messages[result.messages.length - 1];
      if (!result.nextCursor || !oldest || before(oldest.createdAt, window.start)) break;
      messageCursor = result.nextCursor;
    }
  }
  return complete;
}

function toMessageEvent(
  message: ZernioApiMessage,
  conversation: ZernioApiConversation,
  account: ZernioWebhookEvent['account'],
): ZernioWebhookEvent {
  const senderId = message.senderId ?? conversation.participantId ?? conversation.id;
  return {
    id: `poll:${message.id}`,
    event: 'message.received',
    account,
    message: {
      id: message.id,
      conversationId: message.conversationId ?? conversation.id,
      platform: account?.platform ?? '',
      platformMessageId: message.id,
      direction: 'incoming',
      text: message.message ?? null,
      attachments: message.attachments ?? [],
      sender: {
        id: senderId,
        name: message.senderName ?? conversation.participantName ?? null,
        username: senderId === conversation.participantId ? (conversation.participantUsername ?? null) : null,
      },
      sentAt: message.createdAt,
    },
  };
}

interface PostState {
  count: number;
  recheckUntil: number;
}

async function pollComments(
  credentials: ZernioCredentials,
  account: ZernioWebhookEvent['account'],
  sourceId: string,
  window: PollWindow,
  events: ZernioWebhookEvent[],
  allPosts: boolean,
): Promise<boolean> {
  const posts = await zernioClient.listCommentedPosts(credentials.accountId);
  let complete = true;
  for (const post of posts) {
    const stateKey = `zernio:poll:post:${sourceId}:${post.id}`;
    const now = Date.now();
    const state = await readPostState(stateKey);
    const count = post.commentCount ?? 0;
    const changed = !state || state.count !== count;
    const recheckUntil = changed ? now + COMMENTED_POST_RECHECK_MS : (state?.recheckUntil ?? 0);
    if (!allPosts && !changed && now > recheckUntil) continue;

    if (!(await readPostComments(credentials, account, post, window, events))) complete = false;
    await redisService.set(stateKey, JSON.stringify({ count, recheckUntil } satisfies PostState), POST_STATE_TTL_SECONDS);
  }
  return complete;
}

async function readPostState(key: string): Promise<PostState | null> {
  try {
    const raw = await redisService.get(key);
    return raw ? (JSON.parse(raw) as PostState) : null;
  } catch {
    return null;
  }
}

async function readPostComments(
  credentials: ZernioCredentials,
  account: ZernioWebhookEvent['account'],
  post: ZernioApiPost,
  window: PollWindow,
  events: ZernioWebhookEvent[],
): Promise<boolean> {
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_COMMENT_PAGES) return false;
    const result = await zernioClient.listPostComments({ accountId: credentials.accountId, postId: post.id, cursor });
    for (const comment of result.comments) {
      for (const item of [comment, ...(comment.replies ?? []).map((reply) => ({ ...reply, parentId: reply.parentId ?? comment.id }))]) {
        if (!inWindow(item.createdTime, window)) continue;
        events.push(toCommentEvent(item, post, account));
      }
    }
    if (!result.nextCursor) return true;
    cursor = result.nextCursor;
  }
}

function toCommentEvent(
  comment: ZernioApiComment,
  post: ZernioApiPost,
  account: ZernioWebhookEvent['account'],
): ZernioWebhookEvent {
  return {
    id: `poll:${comment.id}`,
    event: 'comment.received',
    account,
    comment: {
      id: comment.id,
      platformPostId: post.id,
      platform: account?.platform ?? '',
      text: comment.message ?? null,
      author: {
        id: comment.from?.id,
        name: comment.from?.name ?? null,
        username: comment.from?.username ?? null,
        isOwnAccount: comment.from?.isOwner ?? false,
      },
      createdAt: comment.createdTime,
      isReply: !!comment.parentId,
      parentCommentId: comment.parentId ?? null,
    },
    post: { platformPostId: post.id, permalink: post.permalink ?? null },
  };
}

async function pollMentions(
  credentials: ZernioCredentials,
  account: ZernioWebhookEvent['account'],
  window: PollWindow,
  events: ZernioWebhookEvent[],
): Promise<boolean> {
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page === MAX_MENTION_PAGES) return false;
    const result = await zernioClient.listMentions({ accountId: credentials.accountId, cursor });
    for (const mention of result.data) {
      if (inWindow(mention.publishedAt, window)) events.push(toMentionEvent(mention, account));
    }
    const oldest = result.data[result.data.length - 1];
    if (!result.nextCursor || !oldest || before(oldest.publishedAt, window.start)) return true;
    cursor = result.nextCursor;
  }
}

function toMentionEvent(mention: ZernioApiMention, account: ZernioWebhookEvent['account']): ZernioWebhookEvent {
  return {
    id: `poll:mention:${mention.id}`,
    event: 'mention.received',
    account,
    mention: {
      id: mention.id,
      platform: mention.platform,
      type: mention.type ?? undefined,
      mediaId: mention.mediaId ?? null,
      postId: mention.postId ?? null,
      commentId: mention.commentId ?? null,
      content: mention.content ?? null,
      authorName: mention.authorName ?? null,
      authorUsername: mention.authorUsername ?? null,
      publishedAt: mention.publishedAt,
    },
  };
}
