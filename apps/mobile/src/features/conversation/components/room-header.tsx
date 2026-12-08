import { useCallback, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronDown, ChevronLeft, Search } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { ConversationHeaderIcon } from '@/src/components/chat/conversation-header-icon';
import { ConversationHeaderTitleSkeleton } from '@/src/components/chat/conversation-header-title-skeleton';
import { XyneAIStarIcon } from '@/src/components/icons';
import { cn } from '@/src/utils/cn';

import {
  FIND_HEADER_PADDING_RIGHT,
  ROOM_HEADER_AVATAR_SIZE,
  ROOM_HEADER_BUTTON_ICON_SIZE,
  ROOM_HEADER_CHANNEL_TITLE_PADDING_LEFT,
  ROOM_HEADER_BUTTON_SIZE,
  ROOM_HEADER_HIT_SLOP,
  ROOM_HEADER_CHEVRON_SIZE,
  ROOM_HEADER_DM_AVATAR_PADDING_LEFT,
  ROOM_HEADER_DM_TITLE_PADDING_LEFT,
  ROOM_HEADER_SUBTITLE_GAP,
  ROOM_HEADER_PADDING_BOTTOM,
  ROOM_HEADER_PADDING_LEFT,
  ROOM_HEADER_PADDING_RIGHT,
  ROOM_HEADER_PADDING_TOP,
  ROOM_HEADER_TITLE_CHEVRON_GAP,
  ROOM_HEADER_TITLE_GAP,
} from '../constants/room';
import { useChannelFindControls } from '../hooks/use-channel-find';
import { useRoomHeader } from '../hooks/use-room-header';
import { colorOf } from '../model/token-color';
import { FindField } from './channel-info/find-field';
import { CallButton, CallTray } from './trays/call-tray';
import { IconButton } from './icon-button';
import { PersonFace } from './person-face';

type RoomHeaderProps = {
  channelId: string;
  postPaintReady: boolean;
  onBack: () => void;
};

export function RoomHeader({ channelId, postPaintReady, onBack }: RoomHeaderProps): ReactElement {
  const insets = useSafeAreaInsets();
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const header = useRoomHeader(channelId, postPaintReady);
  // Find in this channel: its Search button opens it, and while open the field replaces the title.
  const find = useChannelFindControls();
  const isDm = header.kind === 'dm';
  // A DM has no Search button, so it never finds.
  const isFinding = find.isOpen && !isDm;
  const [isCallTrayOpen, setIsCallTrayOpen] = useState(false);
  const openCallTray = useCallback((): void => setIsCallTrayOpen(true), []);
  const closeCallTray = useCallback((): void => setIsCallTrayOpen(false), []);

  return (
    <View className='bg-spaces-background' style={{ paddingTop: insets.top }}>
      <View className='flex-row items-center' style={isFinding ? styles.barFinding : styles.bar}>
        <IconButton label='Back' size={ROOM_HEADER_BUTTON_SIZE} onPress={onBack}>
          <ChevronLeft size={ROOM_HEADER_BUTTON_ICON_SIZE} color={foreground} />
        </IconButton>

        {isFinding ? (
          <FindField
            placeholder={header.isTitlePending ? 'Find in this channel' : `Find in ${header.title}`}
            onQueryCommit={find.onQueryCommit}
            onCancel={find.close}
          />
        ) : (
          <>
            <Pressable
              accessibilityRole='button'
              // The button covers the title, so its label names the room.
              accessibilityLabel={
                header.isTitlePending ? 'Conversation info' : `${header.title}, conversation info`
              }
              hitSlop={ROOM_HEADER_HIT_SLOP}
              onPress={header.onOpenInfo}
              className='min-w-0 flex-1 flex-row items-center active:opacity-60'
              style={isDm ? styles.dmInfo : styles.channelInfo}
            >
              {header.isTitlePending ? (
                <ConversationHeaderTitleSkeleton />
              ) : (
                <>
                  {header.dmUserId ? (
                    <View className='relative'>
                      <PersonFace userId={header.dmUserId} size={ROOM_HEADER_AVATAR_SIZE} />
                      {/* The classic header's presence dot. */}
                      <View
                        className={cn(
                          'absolute bottom-0 right-0 size-2 translate-x-px translate-y-px rounded-full border border-spaces-background',
                          header.isOnline ? 'bg-spaces-indicator-positive' : 'bg-spaces-subtle',
                        )}
                      />
                    </View>
                  ) : null}
                  {header.isPrivateChannel ? (
                    <ConversationHeaderIcon
                      isDM={false}
                      isChannel
                      isPrivateChannel
                      dmProfileUserId={null}
                      isOnline={false}
                    />
                  ) : null}
                  <View className='min-w-0 flex-1' style={isDm ? styles.dmTitles : styles.titles}>
                    <View className='flex-row items-center' style={styles.titleLine}>
                      <Text
                        className='min-w-0 shrink text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'
                        numberOfLines={1}
                      >
                        {header.title}
                      </Text>
                      {isDm ? null : (
                        <ChevronDown size={ROOM_HEADER_CHEVRON_SIZE} color={foreground} />
                      )}
                    </View>
                    {header.subtitle ? (
                      <Text className='text-[12px] leading-4 text-spaces-subtle' numberOfLines={1}>
                        {header.subtitle}
                      </Text>
                    ) : null}
                  </View>
                </>
              )}
            </Pressable>

            <IconButton label='Ask AI' size={ROOM_HEADER_BUTTON_SIZE} onPress={header.onAskAI}>
              <XyneAIStarIcon size={ROOM_HEADER_BUTTON_ICON_SIZE} />
            </IconButton>
            {isDm ? null : (
              <IconButton
                label='Find in this channel'
                size={ROOM_HEADER_BUTTON_SIZE}
                onPress={find.open}
              >
                <Search size={ROOM_HEADER_BUTTON_ICON_SIZE} color={foreground} />
              </IconButton>
            )}
            <CallButton onPress={openCallTray} />
          </>
        )}
      </View>
      {isCallTrayOpen ? (
        <CallTray
          roomName={header.title}
          isDm={isDm}
          onRoomCall={header.onCall}
          onClosed={closeCallTray}
        />
      ) : null}
    </View>
  );
}

const bar = {
  paddingTop: ROOM_HEADER_PADDING_TOP,
  paddingBottom: ROOM_HEADER_PADDING_BOTTOM,
  paddingLeft: ROOM_HEADER_PADDING_LEFT,
} as const;
const titles = { rowGap: ROOM_HEADER_SUBTITLE_GAP } as const;

const styles = StyleSheet.create({
  bar: { ...bar, paddingRight: ROOM_HEADER_PADDING_RIGHT },
  barFinding: { ...bar, paddingRight: FIND_HEADER_PADDING_RIGHT },
  dmInfo: { paddingLeft: ROOM_HEADER_DM_AVATAR_PADDING_LEFT, columnGap: ROOM_HEADER_TITLE_GAP },
  channelInfo: {
    paddingLeft: ROOM_HEADER_CHANNEL_TITLE_PADDING_LEFT,
    columnGap: ROOM_HEADER_TITLE_GAP,
  },
  titles,
  dmTitles: { ...titles, paddingLeft: ROOM_HEADER_DM_TITLE_PADDING_LEFT },
  titleLine: { columnGap: ROOM_HEADER_TITLE_CHEVRON_GAP },
});
