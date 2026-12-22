import type { ReactElement, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { haptics } from '@/src/utils/haptics';

import {
  CHANNEL_INFO_DETAIL_PADDING_Y,
  CHANNEL_INFO_ROW_GAP,
  CHANNEL_INFO_ROW_PADDING_X,
} from '../../constants/channel-info';

type ChannelInfoDetailProps = {
  /** What it says: a description, a status. */
  value: ReactNode;
  /** What that is, small and grey under it ("Description"). */
  caption: string;
  /** Drawn after the text, centred on it (a person's faces). */
  trailing?: ReactNode;
  /** Without it the line is plain text. */
  onPress?: () => void;
  accessibilityLabel?: string;
};

/** A line of the info card: a value over a caption that says what it is. */
export function ChannelInfoDetail({
  value,
  caption,
  trailing,
  onPress,
  accessibilityLabel,
}: ChannelInfoDetailProps): ReactElement {
  const content = (
    <>
      <View className='min-w-0 flex-1'>
        {typeof value === 'string' ? (
          <Text className='text-body font-spaces-normal text-spaces-foreground'>{value}</Text>
        ) : (
          value
        )}
        <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-subtle'>
          {caption}
        </Text>
      </View>
      {trailing}
    </>
  );

  if (!onPress) {
    return (
      <View className='flex-row items-center' style={styles.line}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel ?? caption}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className='flex-row items-center active:opacity-pressed'
      style={styles.line}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: {
    paddingHorizontal: CHANNEL_INFO_ROW_PADDING_X,
    paddingVertical: CHANNEL_INFO_DETAIL_PADDING_Y,
    columnGap: CHANNEL_INFO_ROW_GAP,
  },
});
