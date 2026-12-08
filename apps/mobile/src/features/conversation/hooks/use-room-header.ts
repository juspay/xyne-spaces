import { useCallback } from 'react';
import { useRouter } from 'expo-router';

import { chatOpenProfiler } from '@/src/features/chat/chatOpenProfiler';
import { channelScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';

import { memberCountLabel } from '../model/channel-info';
import { roomKindOf, roomTitle, type RoomKind } from '../model/room-title';

type RoomHeaderModel = {
  isTitlePending: boolean;
  kind: RoomKind;
  title: string;
  /** "24 members" for a channel or group chat; none for a one-to-one chat. */
  subtitle: string | null;
  /** The other person in a one-to-one chat, for the small avatar. */
  dmUserId: string | null;
  isOnline: boolean;
  isPrivateChannel: boolean;
  onOpenInfo: () => void;
  onAskAI: () => void;
  /** Starts the room's call; the call tray has already asked. */
  onCall: () => void;
};

/**
 * What the room header shows and does. The data, call handler and the info and
 * Ask AI routes are the classic header's; search is find in this channel,
 * which `ChannelFindProvider` owns.
 */
export function useRoomHeader(channelId: string, enabled: boolean): RoomHeaderModel {
  chatOpenProfiler.count('conversation_room_header_render');
  const {
    channel,
    displayName,
    isTitlePending,
    isDM,
    isPrivateChannel,
    dmProfileUserId,
    isOnline,
    memberCount,
    handleCallPress,
  } = useConversationHeaderData(channelId, { enabled });

  if (enabled) {
    chatOpenProfiler.count('conversation_room_header_participants_query_render');
  }

  const kind = roomKindOf(channel?.scopeType);
  const router = useRouter();
  const onOpenInfo = useCallback((): void => {
    // Singular per channel, so a quick second tap on the title never stacks a second Info.
    router.push(
      { pathname: '/(protected)/chat/[channelId]/info', params: { channelId } },
      { dangerouslySingular: (name, params) => `${name}:${String(params['channelId'])}` },
    );
  }, [channelId, router]);
  const onAskAI = useCallback((): void => {
    router.push({ pathname: '/xyne-ai', params: channelScopeParams(channel) });
  }, [channel, router]);

  // Chosen from the call tray, which is the confirmation, so it starts at once.
  const onCall = useCallback((): void => {
    void handleCallPress({ confirmed: true });
  }, [handleCallPress]);

  // Group chats are private by nature; only a private channel shows the lock.
  const isPrivate = kind === 'channel' && isPrivateChannel;

  return {
    isTitlePending,
    kind,
    title: roomTitle(displayName, kind, isPrivate),
    subtitle: !isDM && memberCount > 0 ? memberCountLabel(memberCount) : null,
    dmUserId: isDM ? dmProfileUserId : null,
    isOnline,
    isPrivateChannel: isPrivate,
    onOpenInfo,
    onAskAI,
    onCall,
  };
}
