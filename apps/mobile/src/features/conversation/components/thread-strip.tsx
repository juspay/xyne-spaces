import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Pressable, Text, type View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';

import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  FIXED_ROW_MAX_FONT_SCALE,
  ROW_SHADOW,
  THREAD_STRIP_AVATAR_OVERLAP,
  THREAD_STRIP_AVATAR_SIZE,
  THREAD_STRIP_CHEVRON_SIZE,
  THREAD_STRIP_GAP,
  THREAD_STRIP_HEIGHT,
  THREAD_STRIP_MAX_AVATARS,
  THREAD_STRIP_PADDING,
  THREAD_STRIP_RADIUS,
} from '../constants';
import { useNow } from '../hooks/use-now';
import { useSelfFace } from '../hooks/use-self-face';
import { replyCountLabel, stripRepliers, stripTime } from '../model/thread-strip';
import { openFromThreadCardSource, registerThreadCardOpener } from '../thread-card-source';
import { useConversationPalette } from './conversation-palette';
import { OverlappingAvatars } from './overlapping-avatars';

const STRIP_STYLE = {
  boxShadow: ROW_SHADOW,
  height: THREAD_STRIP_HEIGHT,
  borderRadius: THREAD_STRIP_RADIUS,
  paddingHorizontal: THREAD_STRIP_PADDING,
  gap: THREAD_STRIP_GAP,
} as const;

type ThreadStripProps = {
  paintRow: ChatPaintRow;
  /** When the thread last moved (ms), shown on the right as a short relative time. */
  lastActivityAt?: number | undefined;
  onPress: () => void;
};

/** "3 replies" under a message; opens the thread like tapping the message does. */
export const ThreadStrip = memo(function ThreadStrip({
  paintRow,
  lastActivityAt,
  onPress,
}: ThreadStripProps): ReactElement {
  const { subtle } = useConversationPalette();
  const self = useSelfFace();
  const count = paintRow.replyPreview?.count ?? paintRow.replyCount;
  const replierIds = paintRow.replyPreview?.latestReplierIds ?? paintRow.replyPreviewUserIds;
  const repliers = useMemo(
    () => stripRepliers(replierIds ?? [], THREAD_STRIP_MAX_AVATARS),
    [replierIds],
  );

  const time = stripTime(lastActivityAt, useNow());

  // The thread card grows out of the strip, so it notes where it is before
  // opening the thread.
  const stripRef = useRef<View>(null);
  const threadId = paintRow.conversationId;
  useEffect(() => {
    const node = stripRef.current;
    return node ? registerThreadCardOpener(threadId, node) : undefined;
  }, [threadId]);
  const handlePress = useCallback(
    (): void => openFromThreadCardSource(stripRef.current, onPress, THREAD_STRIP_RADIUS),
    [onPress],
  );

  return (
    <Pressable
      accessibilityRole='button'
      ref={stripRef}
      accessibilityLabel={`Open thread, ${replyCountLabel(count)}`}
      onPress={handlePress}
      className='flex-row items-center border border-spaces-outline bg-spaces-background'
      style={STRIP_STYLE}
    >
      {repliers.length > 0 ? (
        <OverlappingAvatars
          userIds={repliers}
          size={THREAD_STRIP_AVATAR_SIZE}
          overlap={THREAD_STRIP_AVATAR_OVERLAP}
          self={self}
        />
      ) : null}
      {/* The row estimates and the thread hook count on the strip's height, so its words grow only so far. */}
      <Text
        className='flex-1 text-[14px] leading-5 tracking-[-0.14px] text-spaces-muted'
        numberOfLines={1}
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
      >
        {replyCountLabel(count)}
      </Text>
      {time ? (
        <Text
          className='text-[14px] leading-5 tracking-[-0.14px] text-spaces-subtle'
          maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
        >
          {time}
        </Text>
      ) : null}
      <ChevronRight size={THREAD_STRIP_CHEVRON_SIZE} color={subtle} />
    </Pressable>
  );
});
