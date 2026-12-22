import type { IndexJob } from '@xyne/orchestrator';
import { AttachmentEntityType, ChannelScopeType } from '@xyne/shared';
import { db } from '@/database/client';

/**
 * Everything a message's Vespa document is built from, read from the database only: no content is parsed here.
 * The thread's mentioned users and senders come from small id queries, not from the thread's messages, so a
 * long thread costs the same as a short one.
 */
export function fetchMessage(job: IndexJob) {
  return readMessage(job.docId);
}

/** The row fetchMessage reads for an existing, not deleted message. */
export type MessageRow = Exclude<Awaited<ReturnType<typeof readMessage>>, null | 'deleted'>;

export async function readMessage(messageId: string) {
  const message = await db.message.findUnique({ where: { messageId } });
  if (!message) {
    return null;
  }
  // A message for one person is not searchable: the index has no per-person rule.
  if (message.isDeleted || message.visibleTo) {
    return 'deleted' as const;
  }

  const conversation = await db.conversation.findUnique({ where: { conversationId: message.conversationId } });
  if (!conversation) {
    throw new Error(`Thread ${message.conversationId} of message ${message.messageId} not found`);
  }

  const [channel, sender, attachments, people] = await Promise.all([
    db.channel.findUnique({ where: { id: conversation.channelId }, select: { name: true, scopeType: true } }),
    db.user.findUnique({ where: { id: message.senderId }, select: { name: true, email: true } }),
    db.messageAttachment.findMany({
      where: { entityId: message.messageId, entityType: AttachmentEntityType.CHAT },
      select: { id: true },
    }),
    readThreadPeople(message.conversationId),
  ]);

  const channelName = await channelDisplayName(channel?.name ?? '', channel?.scopeType);

  return {
    message,
    conversation,
    channelScopeType: channel?.scopeType ?? null,
    channelName,
    sender: { name: sender?.name ?? '', email: sender?.email ?? '' },
    attachmentIds: attachments.map(attachment => attachment.id),
    ...people,
  };
}

/**
 * Who is in a thread, from two small id queries rather than its messages' content: everyone who wrote in it, and
 * everyone the send path recorded as mentioned in it (participants MENTIONED, which also covers group members).
 */
export async function readThreadPeople(conversationId: string) {
  const [senders, mentioned] = await Promise.all([
    db.message.groupBy({ by: ['senderId'], where: { conversationId } }),
    db.conversationParticipant.findMany({
      where: { conversationId, participationType: 'MENTIONED' },
      select: { userId: true },
    }),
  ]);
  return {
    threadSenders: senders.map(row => row.senderId),
    threadMentions: mentioned.map(row => row.userId),
  };
}

/** A DM's channel name is its members' user ids; search shows their names instead. */
export async function channelDisplayName(name: string, scopeType: string | null | undefined): Promise<string> {
  const isDm = scopeType === ChannelScopeType.DM || scopeType === ChannelScopeType.GROUP_DM;
  if (!name || !isDm) {
    return name;
  }
  const memberIds = name.split(',');
  const users = await db.user.findMany({ where: { id: { in: memberIds } }, select: { name: true } });
  return users.map(user => user.name).join(',');
}
