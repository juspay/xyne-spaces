import { useMemo, type ReactElement } from 'react';
import { useNavigationState, useRoute } from 'expo-router/react-navigation';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, Minus } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';
import { parseRepliesMd } from '@xyne/shared';

import { useThreadHeaderActions } from '@/src/components/chat/thread-header-v3/use-thread-header-actions';
import { useConversationHeaderData } from '@/src/hooks/useConversationHeaderData';

import {
  FIXED_ROW_MAX_FONT_SCALE,
  MIN_TOUCH_TARGET,
  THREAD_HEADER_AVATAR_OVERLAP,
  THREAD_HEADER_AVATAR_SIZE,
  THREAD_HEADER_BUTTON_SIZE,
  THREAD_HEADER_GAP,
  THREAD_HEADER_HEIGHT,
  THREAD_HEADER_ICON_SIZE,
  THREAD_HEADER_MAX_AVATARS,
  THREAD_HEADER_PADDING_TOP,
  THREAD_HEADER_PADDING_X,
  THREAD_HEADER_Z_INDEX,
} from '../constants';
import { useParkThread } from '../hooks/use-park-thread';
import { useSelfFace } from '../hooks/use-self-face';
import { roomBeneathCard } from '../model/room-beneath';
import { roomKindOf, roomTitle } from '../model/room-title';
import { replyCountLabel, stripRepliers } from '../model/thread-strip';
import { colorOf } from '../model/token-color';
import { IconButton } from './icon-button';
import { OverlappingAvatars } from './overlapping-avatars';

/** Up and down to 44 for the 36 tall middle button, which is wider already. */
const OPEN_SLOP_Y = (MIN_TOUCH_TARGET - THREAD_HEADER_BUTTON_SIZE) / 2;
const OPEN_HIT_SLOP = { top: OPEN_SLOP_Y, bottom: OPEN_SLOP_Y } as const;

type ThreadHeaderProps = {
  channelId: string;
  threadId: string;
  onBack: () => void;
};

/**
 * The thread card's header (Figma "6 · A thread, opened"): collapse on the
 * left, park on the right, and the repliers with their count between them
 * (which opens the parent conversation). Both controls leave the thread;
 * park also keeps it as a bubble. Over anything but its own room (Activity,
 * Search, another room) the count is followed by "in #room", as that tap is
 * then the way into the room.
 * Absolutely positioned, because the thread screen reserves its height with a
 * spacer below it.
 */
export function ThreadHeader({ channelId, threadId, onBack }: ThreadHeaderProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));
  const { channel, displayName, isDM, isPrivateChannel } = useConversationHeaderData(channelId, {
    enabled: false,
  });
  const { replyCount, repliesMd, rootMessage, handleOpenParentConversation } =
    useThreadHeaderActions({
      channelId,
      threadId,
      channel,
      isDM,
    });
  const replierIds = useMemo(
    () => stripRepliers(parseRepliesMd(repliesMd).repliers, THREAD_HEADER_MAX_AVATARS),
    [repliesMd],
  );
  const self = useSelfFace();
  const roomKind = roomKindOf(channel?.scopeType);
  const roomName = roomTitle(displayName, roomKind, roomKind === 'channel' && isPrivateChannel);
  const title = replyCount > 0 ? replyCountLabel(replyCount) : 'Thread';
  const cardKey = useRoute().key;
  const overOwnRoom = useNavigationState(state => roomBeneathCard(state, cardKey) === channelId);
  const park = useParkThread({
    channelId,
    threadId,
    channelName: roomName,
    rootMessage,
    repliesMd,
    onBack,
  });

  return (
    <View className='absolute left-0 right-0 top-0 bg-spaces-background' style={styles.header}>
      <View className='flex-row items-center' style={styles.controls}>
        <IconButton
          label='Collapse thread'
          size={THREAD_HEADER_BUTTON_SIZE}
          onPress={onBack}
          className='bg-spaces-surface'
        >
          <ChevronDown size={THREAD_HEADER_ICON_SIZE} color={foreground} />
        </IconButton>

        <Pressable
          accessibilityRole='button'
          // The button covers the count, so its label says it too.
          accessibilityLabel={`${title}, open conversation ${roomName}`}
          hitSlop={OPEN_HIT_SLOP}
          onPress={handleOpenParentConversation}
          className='min-w-0 flex-1 flex-row items-center justify-center active:opacity-60'
          style={styles.open}
        >
          <OverlappingAvatars
            userIds={replierIds}
            size={THREAD_HEADER_AVATAR_SIZE}
            overlap={THREAD_HEADER_AVATAR_OVERLAP}
            self={self}
          />
          <View className='min-w-0 shrink items-center'>
            {/* The thread screen reserves the header's height, so its words grow only so far. */}
            <Text
              className='text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'
              numberOfLines={1}
              maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
            >
              {title}
            </Text>
            {overOwnRoom || !displayName ? null : (
              <Text
                className='text-[12px] leading-4 text-spaces-subtle'
                numberOfLines={1}
                maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
              >
                in {roomName}
              </Text>
            )}
          </View>
        </Pressable>

        <IconButton
          label='Park thread'
          size={THREAD_HEADER_BUTTON_SIZE}
          onPress={park}
          className='bg-spaces-surface'
        >
          <Minus size={THREAD_HEADER_ICON_SIZE} color={foreground} />
        </IconButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    zIndex: THREAD_HEADER_Z_INDEX,
    height: THREAD_HEADER_HEIGHT,
    paddingTop: THREAD_HEADER_PADDING_TOP,
    paddingHorizontal: THREAD_HEADER_PADDING_X,
  },
  controls: { height: THREAD_HEADER_BUTTON_SIZE, columnGap: THREAD_HEADER_GAP },
  open: { columnGap: THREAD_HEADER_GAP },
});
