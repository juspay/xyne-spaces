import { memo, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import type {
  ChatListEmptyProps,
  ChatListNoticeProps,
} from '@/src/features/chat/v2/components/chat/chat-renderers';
import { haptics } from '@/src/utils/haptics';

import {
  ROOM_NOTICE_ACTION_GAP,
  ROOM_NOTICE_ACTION_HEIGHT,
  ROOM_NOTICE_ACTION_PADDING_X,
  ROOM_NOTICE_GAP,
} from '../constants/room';
import { FIXED_ROW_MAX_FONT_SCALE, MIN_TOUCH_TARGET } from '../constants/interaction';

/** Up and down to 44; the pill is already wider than that. */
const RETRY_SLOP_Y = (MIN_TOUCH_TARGET - ROOM_NOTICE_ACTION_HEIGHT) / 2;
const RETRY_HIT_SLOP = { top: RETRY_SLOP_Y, bottom: RETRY_SLOP_Y } as const;

/**
 * A room-wide notice in the room's type: a Title line, a
 * Body/Small line under it, and a surface "Try again" pill when the list can
 * retry. The list's overlay centres it and keeps it off the sides.
 */
export const RoomNotice = memo(function RoomNotice({
  title,
  detail,
  onRetry,
}: ChatListNoticeProps): ReactElement {
  return (
    <View
      className='items-center'
      style={{ rowGap: ROOM_NOTICE_GAP }}
      accessibilityLiveRegion='polite'
    >
      <Text
        accessibilityRole='header'
        className='text-center text-[16px] font-medium leading-5 tracking-[-0.24px] text-spaces-foreground'
      >
        {title}
      </Text>
      {detail ? (
        <Text className='text-center text-[14px] leading-5 tracking-[-0.14px] text-spaces-muted'>
          {detail}
        </Text>
      ) : null}
      {onRetry ? (
        <Pressable
          accessibilityRole='button'
          hitSlop={RETRY_HIT_SLOP}
          onPressIn={() => void haptics.buttonTap()}
          onPress={onRetry}
          className='items-center justify-center rounded-full bg-spaces-surface active:opacity-60'
          style={{
            marginTop: ROOM_NOTICE_ACTION_GAP - ROOM_NOTICE_GAP,
            height: ROOM_NOTICE_ACTION_HEIGHT,
            paddingHorizontal: ROOM_NOTICE_ACTION_PADDING_X,
          }}
        >
          <Text
            className='text-[14px] font-medium leading-5 text-spaces-foreground'
            maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
          >
            Try again
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

/**
 * A room or thread with no messages yet, as a room notice. The channel adds
 * the nudge the newer chat list uses; a thread's typing bar already says "Reply".
 */
export const RoomEmpty = memo(function RoomEmpty({ surface }: ChatListEmptyProps): ReactElement {
  return (
    <RoomNotice
      title='No messages yet'
      detail={surface === 'channel' ? 'Send the first one to start the conversation.' : undefined}
    />
  );
});
