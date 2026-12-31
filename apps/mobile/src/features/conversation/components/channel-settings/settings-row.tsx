import type { ReactElement, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import {
  CHANNEL_INFO_ROW_GAP,
  CHANNEL_INFO_ROW_HEIGHT,
  CHANNEL_INFO_ROW_ICON_SIZE,
  CHANNEL_INFO_ROW_PADDING_X,
} from '../../constants/channel-info';

/** Where a row's words start, from the card's edge: for hairlines and what sits under a row. */
export const SETTINGS_TEXT_INSET =
  CHANNEL_INFO_ROW_PADDING_X + CHANNEL_INFO_ROW_ICON_SIZE + CHANNEL_INFO_ROW_GAP;

/** A row with a second line grows from the 48 a one-line row has, by this much top and bottom. */
const ROW_PADDING_Y = 11;

type SettingsRowProps = {
  /** The 20 icon, drawn by the caller. */
  leading: ReactNode;
  label: string;
  /** A muted line under the label: what the setting does. */
  description?: string;
  /** A short value at the end ("Everyone"). */
  value?: string;
  /** A control at the end (a switch); the row itself then doesn't press. */
  trailing?: ReactNode;
  onPress?: () => void;
  /** The label in the danger colour and a warning tick on press. */
  destructive?: boolean;
};

/**
 * A line of the channel's settings, drawn like the info screen's rows: icon,
 * label, and a value or a control at the end. Unlike them it can carry a
 * description, so it grows past their 48 when it has one.
 */
export function SettingsRow({
  leading,
  label,
  description,
  value,
  trailing,
  onPress,
  destructive = false,
}: SettingsRowProps): ReactElement {
  const content = (
    <>
      {leading}
      <View className='min-w-0 flex-1'>
        <Text
          numberOfLines={1}
          className={cn(
            'text-h4 font-spaces-medium',
            destructive ? 'text-spaces-danger' : 'text-spaces-foreground',
          )}
        >
          {label}
        </Text>
        {description ? (
          <Text className='mt-0.5 text-body-xs font-spaces-normal text-spaces-muted'>
            {description}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text
          numberOfLines={1}
          className='shrink text-body-xs font-spaces-normal text-spaces-muted'
        >
          {value}
        </Text>
      ) : null}
      {trailing}
    </>
  );

  if (!onPress || trailing !== undefined) {
    return (
      <View className='flex-row items-center' style={styles.row}>
        {content}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      onPress={() => {
        void (destructive ? haptics.warning() : haptics.buttonTap());
        onPress();
      }}
      className='flex-row items-center active:opacity-pressed'
      style={styles.row}
    >
      {content}
    </Pressable>
  );
}

/** A muted line under a card: why a setting is locked, or what an action does. */
export function SettingsFootnote({ children }: { children: string }): ReactElement {
  return (
    <Text className='text-body-xs font-spaces-normal text-spaces-muted' style={styles.footnote}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: CHANNEL_INFO_ROW_HEIGHT,
    paddingHorizontal: CHANNEL_INFO_ROW_PADDING_X,
    paddingVertical: ROW_PADDING_Y,
    columnGap: CHANNEL_INFO_ROW_GAP,
  },
  footnote: { paddingHorizontal: CHANNEL_INFO_ROW_PADDING_X, paddingTop: 8 },
});
