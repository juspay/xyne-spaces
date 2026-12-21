import { memo, type ReactElement } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';

import {
  MESSAGE_AVATAR_SIZE,
  MESSAGE_BODY_LINE_HEIGHT,
  MESSAGE_GAP,
  MESSAGE_PADDING_Y,
} from '../constants/message-rows';
import {
  CONVERSATION_SKELETON_BAR_HEIGHT,
  CONVERSATION_SKELETON_NAME_WIDTH,
} from '../constants/conversation';
import { useSkeletonPulse } from '../hooks/use-skeleton-pulse';

/** Body line widths for each placeholder row, as shares of the body. */
const ROWS: readonly (readonly `${number}%`[])[] = [['92%', '64%'], ['78%'], ['86%', '40%']];

const ROW_STYLE = { paddingVertical: MESSAGE_PADDING_Y, columnGap: MESSAGE_GAP } as const;
const AVATAR_STYLE = {
  width: MESSAGE_AVATAR_SIZE,
  height: MESSAGE_AVATAR_SIZE,
  borderRadius: MESSAGE_AVATAR_SIZE / 2,
} as const;
const BAR_STYLE = {
  height: CONVERSATION_SKELETON_BAR_HEIGHT,
  borderRadius: CONVERSATION_SKELETON_BAR_HEIGHT / 2,
} as const;
const NAME_BAR_STYLE = { ...BAR_STYLE, width: CONVERSATION_SKELETON_NAME_WIDTH } as const;
/** Each bar is centred on a body line, so the placeholder keeps the rows' own rhythm. */
const LINE_STYLE = { height: MESSAGE_BODY_LINE_HEIGHT, justifyContent: 'center' } as const;

/**
 * The conversation's first-load placeholder: flat message rows (a face, a name and a
 * line or two of words) in the surface colour, pulsing unless motion is
 * reduced. The list's overlay already insets it by the rows' 16.
 */
export const ConversationSkeleton = memo(function ConversationSkeleton(): ReactElement {
  const style = useSkeletonPulse();

  return (
    // One element for screen readers, so iOS reads the label rather than skipping the empty bars.
    <Animated.View
      style={style}
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel='Loading messages'
    >
      {ROWS.map((lines, row) => (
        <View key={row} className='flex-row' style={ROW_STYLE}>
          <View className='bg-spaces-surface' style={AVATAR_STYLE} />
          <View className='min-w-0 flex-1'>
            <View style={LINE_STYLE}>
              <View className='bg-spaces-surface' style={NAME_BAR_STYLE} />
            </View>
            {lines.map((width, line) => (
              <View key={line} style={LINE_STYLE}>
                <View className='bg-spaces-surface' style={[BAR_STYLE, { width }]} />
              </View>
            ))}
          </View>
        </View>
      ))}
    </Animated.View>
  );
});
