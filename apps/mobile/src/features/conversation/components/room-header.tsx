import { useCallback, useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { Search } from 'lucide-react-native';

import { ConversationHeaderIcon } from '@/src/components/chat/conversation-header-icon';
import { ConversationHeaderTitleSkeleton } from '@/src/components/chat/conversation-header-title-skeleton';
import { XyneAIStarIcon } from '@/src/components/icons';
import { cn } from '@/src/utils/cn';

import { ROOM_HEADER_AVATAR_SIZE } from '../constants/room';
import { useChannelFindControls } from '../hooks/use-channel-find';
import { useRoomHeader } from '../hooks/use-room-header';
import { FindField } from './channel-info/find-field';
import { ConversationHeader, type ConversationHeaderMenuItem } from './conversation-header';
import { CallTray } from './trays/call-tray';
import { PersonFace } from './person-face';

type RoomHeaderProps = {
  channelId: string;
  postPaintReady: boolean;
  onBack: () => void;
};

/**
 * The room's glass header: back, the room's name and who is in it (which open
 * its info), then Call and "⋮" with Ask AI and, in a channel or group, Find
 * in this channel. While finding, the field takes the title's capsule and
 * widens into the actions' place, and back (the button or Android's) closes
 * it. It floats over the messages; lay it after the list's `BlurTarget`.
 */
export function RoomHeader({ channelId, postPaintReady, onBack }: RoomHeaderProps): ReactElement {
  const header = useRoomHeader(channelId, postPaintReady);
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
            // The button covers the title, so its label names the room.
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
                    size={ROOM_HEADER_AVATAR_SIZE}
                    radius={ROOM_HEADER_AVATAR_SIZE / 2}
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
          roomName={header.title}
          isDm={isDm}
          onRoomCall={header.onCall}
          onClosed={closeCallTray}
        />
      ) : null}
    </>
  );
}
