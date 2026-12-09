import { useCallback, useState, type ReactElement } from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { Search } from 'lucide-react-native';

import { ConversationHeaderIcon } from '@/src/components/chat/conversation-header-icon';
import { ConversationHeaderTitleSkeleton } from '@/src/components/chat/conversation-header-title-skeleton';
import { XyneAIStarIcon } from '@/src/components/icons';
import { cn } from '@/src/utils/cn';
import { chatOpenProfiler } from '@/src/features/chat/chatOpenProfiler';
import { channelScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';

import { CONVERSATION_HEADER_AVATAR_SIZE } from '../constants/conversation';
import { useChannelFindControls } from '../hooks/use-channel-find';
import { memberCountLabel } from '../model/channel-info';
import {
  conversationKindOf,
  conversationTitle,
  type ConversationKind,
} from '../model/conversation-title';
import { FindField } from './channel-info/find-field';
import { ConversationHeader, type ConversationHeaderMenuItem } from './conversation-header';
import { CallTray } from './trays/call-tray';
import { PersonFace } from './person-face';

type ChannelHeaderModel = {
  isTitlePending: boolean;
  kind: ConversationKind;
  title: string;
  /** "24 members" for a channel or group chat; none for a one-to-one chat. */
  subtitle: string | null;
  /** The other person in a one-to-one chat, for the small avatar. */
  dmUserId: string | null;
  isOnline: boolean;
  isPrivateChannel: boolean;
  onOpenInfo: () => void;
  onAskAI: () => void;
  /** Starts the conversation's call; the call tray has already asked. */
  onCall: () => void;
};

/**
 * What the channel header shows and does. The data, call handler and the
 * info and Ask AI routes are the classic header's; search is find in this
 * channel, which `ChannelFindProvider` owns.
 */
function useChannelHeader(channelId: string, enabled: boolean): ChannelHeaderModel {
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

  const kind = conversationKindOf(channel?.scopeType);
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
    // A thin space after the "#": at the title's size the two otherwise touch.
    title: conversationTitle(displayName, kind, isPrivate).replace(/^#/, '#\u2009'),
    subtitle: !isDM && memberCount > 0 ? memberCountLabel(memberCount) : null,
    dmUserId: isDM ? dmProfileUserId : null,
    isOnline,
    isPrivateChannel: isPrivate,
    onOpenInfo,
    onAskAI,
    onCall,
  };
}

type ChannelHeaderProps = {
  channelId: string;
  postPaintReady: boolean;
  onBack: () => void;
};

/**
 * The channel screen's glass header, for channels, DMs and group chats: back,
 * the conversation's name and who is in it (which open its info), then Call
 * and "⋮" with Ask AI and, in a channel or group, Find in this channel. While finding, the field takes the title's capsule and
 * widens into the actions' place, and back (the button or Android's) closes
 * it. It floats over the messages; lay it after the list's `BlurTarget`.
 */
export function ChannelHeader({
  channelId,
  postPaintReady,
  onBack,
}: ChannelHeaderProps): ReactElement {
  const header = useChannelHeader(channelId, postPaintReady);
  // Find in this channel: "⋮" opens it, and while open the field replaces the title.
  const find = useChannelFindControls();
  const isDm = header.kind === 'dm';
  // A DM has no Find, so it never finds.
  const isFinding = find.isOpen && !isDm;
  const [isCallTrayOpen, setIsCallTrayOpen] = useState(false);
  const openCallTray = useCallback((): void => setIsCallTrayOpen(true), []);
  const closeCallTray = useCallback((): void => setIsCallTrayOpen(false), []);

  const menu: ConversationHeaderMenuItem[] = [
    { id: 'ask-ai', label: 'Ask AI', icon: XyneAIStarIcon, onSelect: header.onAskAI },
    ...(isDm
      ? []
      : [{ id: 'find', label: 'Find in this channel', icon: Search, onSelect: find.open }]),
  ];

  return (
    <>
      <ConversationHeader
        onBack={isFinding ? find.close : onBack}
        actions={
          isFinding ? null : (
            <ConversationHeader.Actions
              onCall={openCallTray}
              menu={[menu]}
              menuLabel='More conversation actions'
            />
          )
        }
      >
        {isFinding ? (
          <FindField
            placeholder={header.isTitlePending ? 'Find in this channel' : `Find in ${header.title}`}
            onQueryCommit={find.onQueryCommit}
          />
        ) : (
          <ConversationHeader.Title
            title={header.title}
            subtitle={header.subtitle}
            // The button covers the title, so its label names the conversation.
            accessibilityLabel={
              header.isTitlePending ? 'Conversation info' : `${header.title}, conversation info`
            }
            onPress={header.onOpenInfo}
            placeholder={header.isTitlePending ? <ConversationHeaderTitleSkeleton /> : undefined}
            avatar={
              header.dmUserId ? (
                <View className='relative'>
                  {/* Round, inside the capsule's round end, as Telegram's. */}
                  <PersonFace
                    userId={header.dmUserId}
                    size={CONVERSATION_HEADER_AVATAR_SIZE}
                    radius={CONVERSATION_HEADER_AVATAR_SIZE / 2}
                  />
                  {/* The classic header's presence dot, on the round face's edge. */}
                  <View
                    className={cn(
                      'absolute bottom-px right-px size-2.5 rounded-full border border-spaces-background',
                      header.isOnline ? 'bg-spaces-indicator-positive' : 'bg-spaces-subtle',
                    )}
                  />
                </View>
              ) : undefined
            }
            leading={
              header.isPrivateChannel ? (
                <ConversationHeaderIcon
                  isDM={false}
                  isChannel
                  isPrivateChannel
                  dmProfileUserId={null}
                  isOnline={false}
                />
              ) : undefined
            }
          />
        )}
      </ConversationHeader>
      {isCallTrayOpen ? (
        <CallTray
          conversationName={header.title}
          isDm={isDm}
          onConversationCall={header.onCall}
          onClosed={closeCallTray}
        />
      ) : null}
    </>
  );
}
