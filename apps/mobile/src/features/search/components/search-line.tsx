import type { ReactElement, ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { haptics } from '@/src/utils/haptics';

/**
 * Every search row's measures, in dp, whatever it shows: a face or tile, the
 * name, the line under it. The tabs line up as one list.
 */
export const SEARCH_LINE = {
  /** The face or tile at the row's start, square. */
  picture: 56,
  /** From the screen's edge to the picture. */
  start: 11,
  /** From the picture to the text. */
  gap: 11,
  /** From the text (or the date) to the screen's edge. */
  end: 15,
  /** Above and below, when the text runs taller than `minHeight`. */
  vertical: 10,
  minHeight: 76,
} as const;

/** The text under a row's name: a message, an excerpt, a person's email. */
export const LINE_TEXT = 'mt-0.5 text-[15.5px] leading-[21px] text-spaces-muted';

/** A row's date, beside its name. */
export const LINE_DATE = 'text-[12px] text-spaces-subtle';

type SearchLineProps = {
  picture: ReactNode;
  title: string;
  /** After the title, smaller and lighter: where the hit is. It is cut short before the title. */
  titleDetail?: string | null;
  /** Lines the title may take. */
  titleLines?: number;
  /** At the title line's end: a date. It keeps its width; the title gives way. */
  titleAside?: ReactNode;
  /** Under the title. */
  children?: ReactNode;
  /** At the row's end: a count. */
  trailing?: ReactNode;
  onPress: () => void;
};

/** One search result: picture, title, and what sits under it, centred on each other, laid out by `SEARCH_LINE`. */
export function SearchLine({
  picture,
  title,
  titleDetail,
  titleLines = 1,
  titleAside,
  children,
  trailing,
  onPress,
}: SearchLineProps): ReactElement {
  const metrics = SEARCH_LINE;
  return (
    <View className='flex-row items-center'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={titleDetail ? `${title}, ${titleDetail}` : title}
        onPress={() => {
          void haptics.buttonTap();
          onPress();
        }}
        className='min-w-0 flex-1 flex-row active:opacity-60'
        style={{
          minHeight: metrics.minHeight,
          paddingLeft: metrics.start,
          paddingRight: trailing ? 0 : metrics.end,
          paddingVertical: metrics.vertical,
          columnGap: metrics.gap,
          alignItems: 'center',
        }}
      >
        <View style={{ width: metrics.picture, height: metrics.picture }}>{picture}</View>
        <View className='min-w-0 flex-1'>
          <View className='flex-row items-start gap-2'>
            <Text
              numberOfLines={titleLines}
              className='shrink text-[16.5px] font-medium leading-[21px] text-spaces-foreground'
            >
              {title}
              {titleDetail ? (
                <Text className='text-[14px] font-normal text-spaces-subtle'>{` · ${titleDetail}`}</Text>
              ) : null}
            </Text>
            {/* As tall as the title's first line, so the date sits beside it. */}
            {titleAside ? (
              <View className='ml-auto h-[21px] shrink-0 justify-center'>{titleAside}</View>
            ) : null}
          </View>
          {children}
        </View>
      </Pressable>
      {trailing ? (
        <View style={{ paddingLeft: 8, paddingRight: metrics.end }}>{trailing}</View>
      ) : null}
    </View>
  );
}

/** A line under a row's name that isn't highlighted: who, what kind, how big. */
export function LineDetail({ children }: { children: ReactNode }): ReactElement {
  return (
    <Text numberOfLines={1} className={LINE_TEXT}>
      {children}
    </Text>
  );
}
