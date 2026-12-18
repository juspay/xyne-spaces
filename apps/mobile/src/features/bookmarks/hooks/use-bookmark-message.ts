import { useSelector } from '@xstate/react';
import { BookmarkEntityType, ChannelScopeType, type Bookmark as BookmarkRow } from '@xyne/shared';
import { useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';

import type { MessageItem } from '@/src/components/message-composer/message-composer.types';
import type { AvatarFallbackUser } from '@/src/components/ui/avatar/avatar.types';
import {
  createChatOpenIntent,
  executeChatOpenIntent,
} from '@/src/features/chat/navigation/chatOpenIntent';
import {
  messageItemToActionsTarget,
  type MessageActionsTarget,
} from '@/src/features/chat/v2/components/message-actions-sheet';
import { buildReminderMessagePreview } from '@/src/features/chat/v3/model/reminder';
import { getChannelDisplayName } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { getDmAvatarUserIds } from '@/src/utils/channel-utils';
import { queries } from '@/src/zero/queries';

import {
  normalizeScopeType,
  readReminderRecord,
  resolveBookmarkChatOpenTarget,
  truncateBookmarkPreview,
  type BookmarkReminderRecord,
  type HydratedBookmarkMessage,
} from '../bookmark-utils';

export type BookmarkMessage = {
  /** The message as it is now; missing until it syncs, or once it is gone. */
  hydratedMessage: HydratedBookmarkMessage | null | undefined;
  hasLiveMessage: boolean;
  /** Nothing to show yet: no reminder's copy of the message, and the message itself still on its way. */
  isLoading: boolean;
  reminder: BookmarkReminderRecord | null;
  /** Empty while unknown, which leaves the message unopenable. */
  channelId: string;
  scopeType: ChannelScopeType | undefined;
  conversationId: string | undefined;
  /** The channel's or the DM partner's name, or "Conversation". */
  channelName: string;
  preview: string;
  /** Set when the message is a reply in a thread. */
  threadId: string | undefined;
  /** A DM's or group's people, for its face; empty for a channel. */
  avatarUserIds: string[];
  avatarFallbackUsers: AvatarFallbackUser[] | undefined;
  presenceUserId: string | undefined;
  open: () => void;
  /** What the reminder picker sets a reminder on; `null` while the message's channel is unknown. */
  actionsTarget: () => MessageActionsTarget | null;
};

/**
 * What a bookmark row shows and does with its message, whichever screen draws
 * it: the message (live, or the reminder's copy of it), where it was sent,
 * the DM partner's face, opening it, and the target the reminder picker takes.
 * Shared by the classic row and the new card, so the two read the same data
 * the same way.
 */
export function useBookmarkMessage(bookmark: BookmarkRow, currentUserId: string): BookmarkMessage {
  const router = useRouter();
  const users = useSelector(stateMachineActor, state => state.context.users);
  const channels = useSelector(stateMachineActor, state => state.context.allChannels);
  const visibleChannels = useSelector(stateMachineActor, state => state.context.visibleChannels);
  const [liveMessage, liveDetails] = useQuery(
    queries.getMessageForActivityV2({ messageId: bookmark.entityId }),
    {
      enabled: bookmark.entityType === BookmarkEntityType.MESSAGE,
    },
  );

  const hydratedMessage = liveMessage as HydratedBookmarkMessage | null | undefined;
  const reminder = readReminderRecord(bookmark.metadata);

  const channelId = reminder?.channelId ?? hydratedMessage?.conversation?.channelId ?? '';
  const channel =
    channels.find(entry => entry.id === channelId) ??
    visibleChannels.find(entry => entry.id === channelId);
  const scopeType = normalizeScopeType(reminder?.channelScopeType ?? channel?.scopeType);
  const conversationId =
    reminder?.conversationId ??
    hydratedMessage?.conversation?.conversationId ??
    hydratedMessage?.conversationId;
  const channelName =
    reminder?.channelName ??
    (channel ? getChannelDisplayName(channel, currentUserId, users) : undefined) ??
    'Conversation';
  const preview = truncateBookmarkPreview(
    reminder?.messagePreview ??
      (hydratedMessage?.isDeleted
        ? 'Message deleted'
        : buildReminderMessagePreview(
            hydratedMessage?.content,
            !!hydratedMessage?.hasAttachment || !!hydratedMessage?.attachments?.length,
          )),
  );
  const initialMessageId =
    reminder?.initialMessageId ?? hydratedMessage?.conversation?.initialMessageId;
  const threadId =
    reminder?.threadId ??
    (initialMessageId && initialMessageId !== bookmark.entityId ? conversationId : undefined);
  const avatarUserIds = useMemo(() => {
    if (
      !channel ||
      (scopeType !== ChannelScopeType.DM && scopeType !== ChannelScopeType.GROUP_DM)
    ) {
      return [];
    }
    return getDmAvatarUserIds({ name: channel.name, scopeType }, currentUserId);
  }, [channel, currentUserId, scopeType]);
  const avatarFallbackUsers = useMemo(() => {
    const identities = avatarUserIds
      .map(id => {
        const user = users.find(entry => entry.id === id);
        if (!user) return null;

        return {
          id,
          ...(user.name ? { name: user.name } : {}),
          ...(user.displayName ? { displayName: user.displayName } : {}),
          ...(user.picture !== undefined ? { picture: user.picture } : {}),
        };
      })
      .filter((identity): identity is NonNullable<typeof identity> => identity !== null);

    return identities.length > 0 ? identities : undefined;
  }, [avatarUserIds, users]);
  const presenceUserId = scopeType === ChannelScopeType.DM ? avatarUserIds[0] : undefined;

  const open = useCallback((): void => {
    const target = resolveBookmarkChatOpenTarget({
      bookmarkEntityId: bookmark.entityId,
      channelId,
      conversationId,
      scopeType,
      reminder,
      hydratedMessage,
    });
    if (!target) return;

    const intent = createChatOpenIntent(
      {
        channelId: target.channelId,
        ...(target.threadId ? { threadId: target.threadId } : {}),
        ...(target.conversationId ? { origin: target.conversationId } : {}),
        messageId: target.messageId,
        ...(target.createdAt !== undefined ? { createdAt: target.createdAt } : {}),
        surface: target.surface,
        ...(target.scopeType ? { scopeType: target.scopeType } : {}),
        openStartedAtMs: Date.now(),
      },
      'activity',
    );

    if (intent) {
      executeChatOpenIntent(router, intent);
    }
  }, [bookmark.entityId, channelId, conversationId, hydratedMessage, reminder, router, scopeType]);

  const actionsTarget = useCallback((): MessageActionsTarget | null => {
    if (!channelId) return null;
    return messageItemToActionsTarget((liveMessage ?? null) as unknown as MessageItem | null, {
      channelId,
      ...(threadId ? { threadId } : {}),
      ...(scopeType ? { channelScopeType: scopeType } : {}),
      ...(channelName ? { channelName } : {}),
    });
  }, [channelId, channelName, liveMessage, scopeType, threadId]);

  return {
    hydratedMessage,
    hasLiveMessage: !!liveMessage,
    isLoading: !reminder && !liveMessage && liveDetails.type === 'unknown',
    reminder,
    channelId,
    scopeType,
    conversationId,
    channelName,
    preview,
    threadId,
    avatarUserIds,
    avatarFallbackUsers,
    presenceUserId,
    open,
    actionsTarget,
  };
}
