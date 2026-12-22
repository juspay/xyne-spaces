import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { queries } from '@xyne/shared/zero/queries';
import { useMemo } from 'react';

import type { MessageAttachment } from '@/src/hooks/useThreadConversationPreview';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useChannel, useChannelDisplayName } from '@/src/hooks/useChannels';
import { useUsersById } from '@/src/hooks/useUsers';
import type { ConversationParticipantRow } from '@/src/utils/threadsSnapshotCache';

import {
  buildThreadCard,
  peopleLabel,
  type ThreadCardModel,
  type ThreadMessage,
} from '../model/thread-card';

export type ThreadPlaceKind = 'channel' | 'private' | 'dm' | 'group';

export type ThreadCardMessage = ThreadMessage & {
  senderName: string;
  attachments: MessageAttachment[];
};

export type ThreadCardData =
  | { status: 'loading' }
  /** You no longer follow it, wherever you unfollowed it: the card shows nothing. */
  | { status: 'unfollowed' }
  | {
      status: 'ready';
      channelId: string;
      conversationId: string;
      /** "mobile", the DM's person, or the group DM's names. */
      place: string;
      placeKind: ThreadPlaceKind;
      people: string;
      isYourThread: boolean;
      card: ThreadCardModel<ThreadCardMessage>;
    };

type QueryAttachment = {
  readonly id: string;
  readonly mimetype?: string | null;
  readonly originalFilename?: string | null;
  readonly size?: number | null;
  readonly metadata?: unknown;
};

function toAttachment(attachment: QueryAttachment): MessageAttachment {
  return {
    id: attachment.id,
    mimetype: attachment.mimetype ?? 'application/octet-stream',
    ...(attachment.originalFilename ? { originalFilename: attachment.originalFilename } : {}),
    ...(attachment.size !== null && attachment.size !== undefined ? { size: attachment.size } : {}),
    ...(attachment.metadata ? { metadata: attachment.metadata as { duration?: number } } : {}),
  };
}

/**
 * One thread of the list, as its card shows it: where it lives, who's in it,
 * the first message and the replies the card picks (see `buildThreadCard`).
 *
 * Reads the same live thread query the classic row did, so a reply, an edit or
 * a mark-read anywhere shows on the card as it lands.
 */
export function useThreadCard(row: ConversationParticipantRow, selfId: string): ThreadCardData {
  const channelId = row.channelId ?? '';
  const channel = useChannel(channelId);
  const place = useChannelDisplayName(channel, selfId);
  const usersById = useUsersById();

  const query = useMemo(
    () =>
      queries.threadConversationV2({
        conversationId: row.conversationId,
        ...(row.channelId ? { channelId: row.channelId } : {}),
        isMember: true,
      }),
    [row.channelId, row.conversationId],
  );
  const [conversation] = useCachedQuery(query, { enabled: !!row.conversationId });

  return useMemo((): ThreadCardData => {
    if (!conversation) return { status: 'loading' };

    const nameOf = (userId: string): string => {
      const user = usersById.get(userId);
      return user?.displayName ?? user?.name ?? 'Unknown';
    };
    const messages: ThreadCardMessage[] = (conversation.messages ?? []).map(message => ({
      messageId: message.messageId,
      senderId: message.senderId,
      content: message.content ?? '',
      createdAt: message.createdAt,
      isDeleted: !!message.isDeleted,
      edited: !!message.edited,
      msgType: String(message.msgType ?? ''),
      senderName: message.senderId === selfId ? 'You' : nameOf(message.senderId),
      attachments: (message.attachments ?? []).map(toAttachment),
    }));

    // The participant row is live; the list's row can be a page behind. A
    // thread you were mentioned into and never opened has no last read yet:
    // everything from the moment you joined it is new to you.
    const participant = conversation.participants;
    // Live too: unfollowed on another screen, it hides; followed again (a
    // mention follows you back in), it shows again.
    if (participant?.isSubscribed === false) return { status: 'unfollowed' };
    const lastReadAt = participant?.lastReadAt ?? row.lastReadAt ?? null;
    const joinedAt = participant?.joinedAt ?? row.joinedAt ?? null;
    const readUpTo = lastReadAt ?? (joinedAt !== null ? joinedAt - 1 : null);

    const firstNames: string[] = [];
    let includesYou = false;
    for (const message of messages) {
      if (message.msgType === 'SYSTEM') continue;
      if (message.senderId === selfId) {
        includesYou = true;
        continue;
      }
      const first = nameOf(message.senderId).split(' ')[0] ?? '';
      if (first && !firstNames.includes(first)) firstNames.push(first);
    }

    const isDm = channel?.scopeType === ChannelScopeType.DM;
    const isGroup = channel?.scopeType === ChannelScopeType.GROUP_DM;
    const placeKind: ThreadPlaceKind = isDm
      ? 'dm'
      : isGroup
        ? 'group'
        : channel?.visibility === ChannelVisibility.PRIVATE
          ? 'private'
          : 'channel';

    const card = buildThreadCard(messages, readUpTo, selfId);
    return {
      status: 'ready',
      channelId,
      conversationId: row.conversationId,
      place,
      placeKind,
      people: peopleLabel(firstNames, includesYou),
      isYourThread: card.root?.senderId === selfId,
      card,
    };
  }, [
    channel?.scopeType,
    channel?.visibility,
    channelId,
    conversation,
    place,
    row.conversationId,
    row.joinedAt,
    row.lastReadAt,
    selfId,
    usersById,
  ]);
}
