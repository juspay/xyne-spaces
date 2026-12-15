import type { ExternalSource } from '@prisma/client';
import { EmailType, FormFieldType } from '@xyne/shared';
import { BaseTransformer } from '@/integrations/core/baseTransformer';
import type { NormalizedData, ParseResult } from '@/integrations/core/types';
import { SOCIAL_MEDIA_INTERACTION_TYPES } from '@/integrations/social-media/constants';
import { db } from '@/database/client';
import { readRowFacts } from '@/database/readFacts';
import { derive } from '@xyne/spec';
import { extractTextDigest } from '@xyne/transform';
import { logger } from '@/utils/logger';
import { xApiClient } from './client';
import {
  X_ACCOUNT_FIELD,
  X_AUTHOR_ID_FIELD,
  X_CUSTOMER_NAME_FIELD,
  X_DM_THREAD_PREFIX,
  X_HANDLE_FIELD,
  X_MESSAGE_TYPES,
  X_POST_LINK_FIELD,
  X_POST_THREAD_PREFIX,
  X_PROFILE_LINK_FIELD,
  X_TYPE_FIELD,
  type XMessageType,
} from './constants';
import { xDeskAccounts, type XDeskAccount } from './deskAccounts';
import { xchatAccountFor, xTokenService } from './tokenService';
import type { XChatPayload, XInboundItem, XPost, XUser } from './types';
import { dmConversationIdFromChat, xchatService } from './xchat';

const TAG = '[XTransformer]';

/** Inbound items ready to map: posts and plaintext DMs (XChat already decrypted). */
export type XReadyItem = Exclude<XInboundItem, { kind: 'xchat' }>;

/** Shown when an XChat message cannot be read here; the agent still sees who wrote and when. */
export const XCHAT_LOCKED_TEXT =
  '🔒 Encrypted XChat message. Enable XChat in this desk\'s X settings to read it here, or open X to read and reply.';
export const XCHAT_UNREADABLE_TEXT = '🔒 Encrypted XChat message that could not be decrypted. Open X to read and reply.';
/** Shared start of both placeholders: how a stored placeholder body is recognised. */
const XCHAT_PLACEHOLDER_MARK = '🔒 Encrypted XChat message';
const isPlaceholderText = (text: string) => text.startsWith(XCHAT_PLACEHOLDER_MARK);

/**
 * What is stored for this message id already: nothing, a locked/unreadable XChat placeholder (the
 * decrypted id equals the event's payload.id, live-verified), or the message itself.
 */
async function storedState(sourceId: string, externalId: string): Promise<'none' | 'placeholder' | 'stored'> {
  const stored = await db.externalMessage.findUnique({
    where: { externalSourceId_externalId: { externalSourceId: sourceId, externalId } },
    select: { entityId: true },
  });
  if (!stored) return 'none';
  if (!stored.entityId) return 'stored';
  const email = await db.email.findUnique({ where: { id: stored.entityId }, select: { body: true, workspaceId: true } });
  if (!email) return 'stored';
  // The body is sealed: a stored placeholder is recognised by its digest (a placeholder is stored
  // as the item's text, one of the two placeholder texts).
  const facts = await readRowFacts('Email', email, { body: { textDigest: derive.textDigest } }, email.workspaceId);
  return facts.body?.textDigest !== undefined && PLACEHOLDER_DIGESTS.has(facts.body.textDigest) ? 'placeholder' : 'stored';
}

const PLACEHOLDER_DIGESTS = new Set([XCHAT_LOCKED_TEXT, XCHAT_UNREADABLE_TEXT].map((text) => extractTextDigest(text)));

/**
 * Dedup key: the resource id (Post id / DM event id), scoped to the source. `event_uuid` is not
 * usable — live tests showed it differs per transport for DMs and is shared by the mention and
 * reply events of one Post.
 */
export const xPostExternalId = (sourceId: string, postId: string) => `${sourceId}:post:${postId}`;
export const xDmExternalId = (sourceId: string, dmEventId: string) => `${sourceId}:dm:${dmEventId}`;

/**
 * One ticket per customer per public conversation. Keying on conversation_id alone would merge
 * every customer who replies under the same brand Post into one ticket. Shared by all accounts of a
 * desk (core matches threads by channel): a customer talking to two of them has one ticket.
 */
export const xPostThreadId = (conversationId: string, authorId: string) =>
  `${X_POST_THREAD_PREFIX}${conversationId}:${authorId}`;
export const xDmThreadId = (dmConversationId: string) => `${X_DM_THREAD_PREFIX}${dmConversationId}`;

export const xPostUrl = (postId: string, username?: string) =>
  `https://x.com/${username ?? 'i/web'}/status/${postId}`;

/** A repost of someone's Post: X raises a mention for it when that Post mentions the account. */
const isRepost = (post: XPost): boolean => !!post.referenced_tweets?.some((r) => r.type === 'retweeted');

/** Fields every X ticket gets; what X did not tell us is left out rather than blanked. */
function commonFields(
  source: Pick<ExternalSource, 'displayName'>,
  type: XMessageType,
  customerId: string,
  customer: XUser | undefined,
): NonNullable<NormalizedData['ticketCustomFields']> {
  const values: Array<[string, string | undefined]> = [
    [X_ACCOUNT_FIELD, source.displayName && `@${source.displayName}`],
    [X_TYPE_FIELD, type],
    [X_AUTHOR_ID_FIELD, customerId],
    [X_HANDLE_FIELD, customer?.username && `@${customer.username}`],
    [X_CUSTOMER_NAME_FIELD, customer?.name],
    [X_PROFILE_LINK_FIELD, customer?.username && `https://x.com/${customer.username}`],
  ];
  return values.flatMap(([fieldName, value]) => (value ? [{ fieldName, fieldType: FormFieldType.STRING, value }] : []));
}

export function transformXInbound(
  item: XReadyItem,
  source: Pick<ExternalSource, 'id' | 'displayName'>,
  opts: { replacesPlaceholder?: boolean } = {},
): NormalizedData {
  const brand = source.displayName ? [`@${source.displayName}`] : [];

  if (item.kind === 'post') {
    const { post, author } = item;
    const handle = author?.username ? `@${author.username}` : post.author_id;
    const link = xPostUrl(post.id, author?.username);
    const isReply = item.eventType === 'post.reply.create' || post.referenced_tweets?.some((r) => r.type === 'replied_to');
    const type = isRepost(post) ? X_MESSAGE_TYPES.REPOST : isReply ? X_MESSAGE_TYPES.REPLY : X_MESSAGE_TYPES.MENTION;
    return {
      externalId: xPostExternalId(source.id, post.id),
      externalThreadId: xPostThreadId(post.conversation_id ?? post.id, post.author_id),
      author: { name: handle, externalId: post.author_id },
      content: post.text,
      emailData: {
        subject: `X ${type.toLowerCase()} from ${handle}`,
        from: handle,
        to: brand,
        type: EmailType.DEFAULT,
        skipBlockingCheck: true,
      },
      metadata: {
        eventType: SOCIAL_MEDIA_INTERACTION_TYPES.MENTION,
        timestamp: post.created_at ? new Date(post.created_at) : new Date(),
        source: 'social-media',
        fromEmailAddress: author?.username ?? post.author_id,
        webUrl: link,
        postId: post.id,
        ...(post.conversation_id && { conversationId: post.conversation_id }),
      },
      ticketCustomFields: [
        ...commonFields(source, type, post.author_id, author),
        { fieldName: X_POST_LINK_FIELD, fieldType: FormFieldType.STRING, value: link },
      ],
    };
  }

  const handle = item.sender?.username ? `@${item.sender.username}` : item.senderId;
  const isXChat = item.channel === 'xchat';
  return {
    externalId: xDmExternalId(source.id, item.id),
    externalThreadId: xDmThreadId(item.conversationId),
    author: { name: handle, externalId: item.senderId },
    content: item.text,
    emailData: {
      subject: `X ${isXChat ? 'chat' : 'DM'} from ${handle}`,
      from: handle,
      to: brand,
      type: EmailType.DEFAULT,
      skipBlockingCheck: true,
      // Readable text replaces a placeholder stored earlier under the same id; without this ingest
      // would see a duplicate and keep the placeholder forever (see storedState).
      ...(opts.replacesPlaceholder && { updateExisting: true }),
    },
    metadata: {
      eventType: SOCIAL_MEDIA_INTERACTION_TYPES.DM,
      timestamp: item.createdAt,
      source: 'social-media',
      fromEmailAddress: item.sender?.username ?? item.senderId,
      dmEventId: item.id,
      ...(isXChat && { xchat: true }),
    },
    ticketCustomFields: commonFields(source, isXChat ? X_MESSAGE_TYPES.XCHAT : X_MESSAGE_TYPES.DM, item.senderId, item.sender),
  };
}

/** Users looked up because the event did not include them. Small, process-wide. */
const senderCache = new Map<string, XUser>();
const SENDER_CACHE_MAX = 5_000;

async function lookupSender(source: ExternalSource, userId: string): Promise<XUser | undefined> {
  const hit = senderCache.get(userId);
  if (hit) return hit;
  try {
    const user = await xTokenService.withUserToken(source, (token) => xApiClient.getUser(token, userId));
    if (senderCache.size >= SENDER_CACHE_MAX) senderCache.delete(senderCache.keys().next().value!);
    senderCache.set(userId, user);
    return user;
  } catch (error) {
    logger.warn(`${TAG} Sender lookup failed`, { userId, error: String(error) });
    return undefined;
  }
}

/**
 * Decrypts a `chat.received` payload with the source's XChat keys. A message that cannot be read
 * (XChat not enabled, or decryption failed) still becomes a ticket entry with a placeholder, so
 * nothing a customer sends is silently dropped. Group chats are skipped for now.
 */
export async function decryptXChatPayload(payload: XChatPayload, source: ExternalSource): Promise<XReadyItem[]> {
  const conversationId = dmConversationIdFromChat(payload.conversation_id);
  if (!conversationId) {
    logger.info(`${TAG} Skipping XChat group message`, { sourceId: source.id });
    return [];
  }
  const sender = await lookupSender(source, payload.sender_id);
  const placeholder = (text: string): XReadyItem => ({
    kind: 'dm',
    id: payload.id,
    conversationId,
    senderId: payload.sender_id,
    text,
    createdAt: new Date(Number(payload.created_at_msec) || Date.now()),
    sender,
    channel: 'xchat',
  });

  const account = xchatAccountFor(source);
  if (!account) {
    xchatService.forget(source.id); // keys were removed; drop any copy this process still holds
    return [placeholder(XCHAT_LOCKED_TEXT)];
  }
  try {
    const { messages, failed } = await xchatService.decrypt(account, [
      payload.conversation_key_change_event ?? '',
      payload.encoded_event,
    ]);
    // Decrypted fine but not a text message (reaction, edit, delete, key change): nothing to show.
    if (messages.length === 0) return failed > 0 ? [placeholder(XCHAT_UNREADABLE_TEXT)] : [];
    return messages.map((m) => ({
      kind: 'dm' as const,
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      text: m.text,
      createdAt: m.createdAt,
      sender: m.senderId === payload.sender_id ? sender : undefined,
      channel: 'xchat' as const,
    }));
  } catch (error) {
    logger.error(`${TAG} XChat decrypt failed`, { sourceId: source.id, error: String(error) });
    return [placeholder(XCHAT_UNREADABLE_TEXT)];
  }
}

const senderIdOf = (item: XInboundItem): string =>
  item.kind === 'post' ? item.post.author_id : item.kind === 'dm' ? item.senderId : item.payload.sender_id;

/** Whether another account of the desk already received this Post (it mentions both). */
async function receivedByAnotherAccount(postId: string, others: XDeskAccount[]): Promise<boolean> {
  if (others.length === 0) return false;
  const stored = await db.externalMessage.findFirst({
    where: { externalId: { in: others.map((a) => xPostExternalId(a.id, postId)) } },
    select: { id: true },
  });
  return !!stored;
}

export class XTransformer extends BaseTransformer<XInboundItem, NormalizedData[]> {
  async transform(item: XInboundItem, source?: ExternalSource): Promise<ParseResult<NormalizedData[]>> {
    if (!source) return { success: false, error: 'Missing source for X transform' };
    if (item?.kind !== 'post' && item?.kind !== 'dm' && item?.kind !== 'xchat') {
      return { success: false, error: 'Invalid X inbound item' };
    }
    const others = (await xDeskAccounts(source.channelId)).filter((a) => a.id !== source.id);
    // Written by another connected account of this desk, e.g. our own reply to a customer who
    // mentioned both: not a customer message.
    if (others.some((a) => a.isActive && a.externalIdentifier === senderIdOf(item))) return { success: true, data: [] };
    // Answers another connected account of this desk: that one receives it too, and should keep it,
    // so the conversation stays with the account the customer answered. Unless it was connected
    // later than the Post: it never reads that far back.
    if (item.kind === 'post') {
      const { in_reply_to_user_id: answered, created_at: postedAt } = item.post;
      const keeper = others.find((a) => a.isActive && a.externalIdentifier === answered);
      if (keeper && postedAt && keeper.createdAt <= new Date(postedAt)) return { success: true, data: [] };
    }
    if (item.kind === 'xchat') {
      const items = await decryptXChatPayload(item.payload, source);
      return { success: true, data: (await Promise.all(items.map((i) => this.toNormalized(i, source)))).flat() };
    }
    if (item.kind === 'post' && (await receivedByAnotherAccount(item.post.id, others))) return { success: true, data: [] };
    return { success: true, data: await this.toNormalized(item, source, { resolveSender: true }) };
  }

  /**
   * A message already stored produces nothing, so core never re-runs it: a re-read (manual fetch,
   * gap repair, catch-up, a streamed copy of a polled message) would otherwise go through core's
   * duplicate path, re-download attachments and re-run postprocess, which reopens resolved
   * tickets. The one exception: readable text for a stored XChat placeholder replaces it in place
   * (updateExisting, which neither reopens nor backdates).
   */
  private async toNormalized(
    item: XReadyItem,
    source: ExternalSource,
    opts: { resolveSender?: boolean } = {},
  ): Promise<NormalizedData[]> {
    const externalId = item.kind === 'post' ? xPostExternalId(source.id, item.post.id) : xDmExternalId(source.id, item.id);
    const stored = await storedState(source.id, externalId);
    const readableXChat = item.kind === 'dm' && item.channel === 'xchat' && !isPlaceholderText(item.text);
    const replacesPlaceholder = stored === 'placeholder' && readableXChat;
    if (stored !== 'none' && !replacesPlaceholder) return [];
    // Polled XChat messages carry ids only, and a reply event may come without its author: resolve
    // the handle so the ticket shows @customer.
    if (opts.resolveSender && item.kind === 'dm' && !item.sender) {
      item = { ...item, sender: await lookupSender(source, item.senderId) };
    } else if (opts.resolveSender && item.kind === 'post' && !item.author) {
      item = { ...item, author: await lookupSender(source, item.post.author_id) };
    }
    return [transformXInbound(item, source, { replacesPlaceholder })];
  }
}
