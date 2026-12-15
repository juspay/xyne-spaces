import type { ReactElement, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

/** The picture at a row's start: a thumbnail, a face, a letter or a file's tile. */
export const LIST_LINE_LEADING = 48;
const PADDING_X = 12;
const GAP = 12;
/** Where a row's text starts, and so its divider. */
export const LIST_LINE_TEXT_INSET = PADDING_X + LIST_LINE_LEADING + GAP;

type ListLineProps = {
  leading: ReactNode;
  title: string;
  /** After the title, smaller and lighter: where the row belongs. It is cut short before the title is. */
  titleDetail?: string | null;
  /** Beside the title, at the line's end: a time. It keeps its width; the title gives way. */
  titleAside?: ReactNode;
  /** Under the title: a line of detail, or several (a link's description and address). */
  children?: ReactNode;
  /** At the row's end: a menu's trigger. */
  trailing?: ReactNode;
  /** Space between the picture and the text, when not the usual 12. Rows with a divider keep 12. */
  leadingGap?: number;
  /** Top-aligned for rows of several lines, centred for one line of detail. */
  alignTop?: boolean;
  /** A heavier title, for rows whose detail runs to several lines. */
  strong?: boolean;
  accessibilityRole?: 'button' | 'link';
  onPress: () => void;
};

/** A row of a conversation's list (members, files, links): picture, title, detail. */
export function ListLine({
  leading,
  title,
  titleDetail,
  titleAside,
  children,
  trailing,
  leadingGap,
  alignTop = false,
  strong = false,
  accessibilityRole = 'button',
  onPress,
}: ListLineProps): ReactElement {
  return (
    <View className='flex-row items-center'>
      <Pressable
        accessibilityRole={accessibilityRole}
        accessibilityLabel={titleDetail ? `${title}, ${titleDetail}` : title}
        onPress={() => {
          void haptics.buttonTap();
          onPress();
        }}
        className='min-w-0 flex-1 flex-row active:opacity-pressed'
        style={[
          styles.line,
          alignTop ? styles.top : styles.centre,
          leadingGap !== undefined && { columnGap: leadingGap },
        ]}
      >
        <View style={styles.leading}>{leading}</View>
        <View className='min-w-0 flex-1'>
          <View className='flex-row items-center gap-2'>
            <Text
              numberOfLines={1}
              className={cn(
                'shrink text-h4 text-spaces-foreground',
                strong && 'font-spaces-semibold',
              )}
            >
              {title}
              {titleDetail ? (
                <Text className='text-body-sm font-spaces-normal text-spaces-subtle'>{` · ${titleDetail}`}</Text>
              ) : null}
            </Text>
            {titleAside ? <View className='ml-auto shrink-0'>{titleAside}</View> : null}
          </View>
          {children}
        </View>
      </Pressable>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  );
}

/** A line of detail under a row's title. */
export function ListLineDetail({
  children,
  lines = 1,
}: {
  children: ReactNode;
  lines?: number;
}): ReactElement {
  return (
    <Text numberOfLines={lines} className='text-body-sm font-spaces-normal text-spaces-subtle'>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  line: { paddingHorizontal: PADDING_X, paddingVertical: 8, columnGap: GAP },
  top: { alignItems: 'flex-start' },
  centre: { alignItems: 'center' },
  leading: { width: LIST_LINE_LEADING, height: LIST_LINE_LEADING },
  trailing: { paddingRight: 14 },
});
