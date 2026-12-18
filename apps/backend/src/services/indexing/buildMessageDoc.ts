import { indexableTagNames, isCiphertextValue, parseAppliedTags } from '@xyne/shared';
import { channelSchema, VespaDocType, type VespaChatMessageDocument } from '@/vespa/src/types';
import { getRef, toDateString, toTimestamp } from '@/zero/vespa-injection/core/docHelpers';
import type { MessageRow } from './fetchMessage';

/**
 * The fields built from a message's content. Without DB encryption they are plaintext; with it, text
 * and links are the encryption service's ciphertext and the mention ids come from its facts.
 */
export interface MessageContentFields {
  /** The vespaMessageText template's result. */
  text: string;
  /** The vespaMessageLinks template's result: a JSON array of links, or its ciphertext. */
  links: string;
  /** The vespaMessageHasLinks template's result: `"true"` / `"false"`, or its ciphertext. Used only with encrypted links. */
  hasLinks: string;
  /** Facts userIds. */
  mentions: string[];
  /** Facts spanMentionGroupIds. */
  groupMentions: string[];
  /** Facts channelMentionIds. */
  channelMentions: string[];
}

/** A message document as written: links and hasLinks differ only while the links are still encrypted. */
export type MessageDoc = Omit<VespaChatMessageDocument, 'links' | 'hasLinks'> & {
  links: string[] | string;
  hasLinks: boolean | string;
};

/**
 * The message's Vespa document, field for field as mapMessage builds it, from what fetchMessage read and
 * the content fields. Pure: no database, no network, and it never reads the content itself.
 */
export function buildMessageDoc(row: MessageRow, content: MessageContentFields): MessageDoc {
  const { message, conversation } = row;
  const isRootMessage = message.messageId === conversation.initialMessageId;
  const messageActs = indexableTagNames(parseAppliedTags(message.messageActs));
  const threadType = indexableTagNames(parseAppliedTags(conversation.threadType));

  // Encrypted links stay one ciphertext for the gateway to open, and hasLinks is the encryption service's ciphertext too.
  let links: string[] | string;
  let hasLinks: boolean | string;
  if (isCiphertextValue(content.links)) {
    links = content.links;
    hasLinks = content.hasLinks;
  } else {
    links = JSON.parse(content.links) as string[];
    hasLinks = links.length > 0;
  }

  const doc: MessageDoc = {
    docId: message.messageId,
    docType: VespaDocType.MESSAGE,
    text: content.text,
    links,
    hasLinks,
    username: row.sender.name,
    userEmail: row.sender.email,
    image: '',
    userId: message.senderId,
    createdAtTimestamp: toTimestamp(message.createdAt),
    createdAt: toDateString(message.createdAt),
    updatedAt: toDateString(message.createdAt),
    deletedAt: 0,
    channelRef: getRef(channelSchema, conversation.channelId),
    threadId: message.conversationId,
    isRootMessage,
    messageActs,
    channelWeightedSet: { [`channel:${conversation.channelId}`]: 1 },
    userWeightedSet: { [`user:${message.senderId}`]: 1 },
    attachmentIds: row.attachmentIds,
    reactions: 0,
    replyCount: conversation.replyCount || 0,
    replyUsersCount: 0,
    mentions: content.mentions,
    channelMentions: content.channelMentions,
    groupMentions: content.groupMentions,
    metadata: JSON.stringify(message.metadata || {}),
    threadMentions: row.threadMentions,
    threadSenders: row.threadSenders,
    messageChannelName: row.channelName || '',
    messageType: message.msgType || 'USER',
  };
  // Only the root message carries the thread's types, so a change to them refeeds one document.
  if (isRootMessage && threadType.length > 0) {
    doc.threadType = threadType;
  }
  return doc;
}
