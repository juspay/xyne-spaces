import type { LegendListRef } from '@legendapp/list/react-native';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { LinearTransition, ReduceMotion, useReducedMotion } from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, TEXT_STEPS, cssVar } from '@/src/design-system';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import type { GlyphProps } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';

import { colorOf } from '../../model/token-color';
import { ListEmpty } from '../channel-lists/list-empty';
import { CardsSkeleton } from './card-placeholder';
import { CardTrayIllustration } from './card-tray-illustration';

export type CardSectionTone = 'warning' | 'strong' | 'muted';

/** A run of cards under one heading: "Today", "Overdue 2", "Suggested by Twin 2". */
export type CardSection<T> = {
  key: string;
  label: string;
  /** After the label, quieter: a count or a date. */
  detail: string;
  tone: CardSectionTone;
  /** Before the label, in the accent: Twin's sparkle. */
  icon?: ComponentType<GlyphProps>;
  items: readonly T[];
};

type ListEntry<T> =
  | {
      type: 'section';
      key: string;
      label: string;
      detail: string;
      tone: CardSectionTone;
      icon: ComponentType<GlyphProps> | undefined;
      /** Fixed, so the list places what follows before drawing it. */
      height: number;
    }
  | { type: 'card'; key: string; item: T };

type SectionEntry = Extract<ListEntry<unknown>, { type: 'section' }>;

/** Air under the last card, above the bottom bar. */
const CARD_LIST_END_GAP = 16;
/** A card with a two-line message, and the gap under it. */
const CARD_ESTIMATED_HEIGHT = 144;
/** A section header's space above plus below its line: 16 + 8 under the chips, 4 + 8 between cards. */
const CARD_SECTION_SPACE = { first: 24, rest: 12 } as const;

const ITEM_LAYOUT = LinearTransition.duration(DURATION.normal).reduceMotion(ReduceMotion.System);

const styles = StyleSheet.create({ fill: { flex: 1 } });

const keyExtractor = (entry: ListEntry<unknown>): string => entry.key;
const getItemType = (entry: ListEntry<unknown>): string => entry.type;
// Headers are sized up front; cards are measured.
const getFixedItemSize = (entry: ListEntry<unknown>): number | undefined =>
  entry.type === 'section' ? entry.height : undefined;

type CardListPageProps<T> = {
  sections: readonly CardSection<T>[];
  keyOf: (item: T) => string;
  renderCard: (item: T) => ReactElement;
  /** Nothing to show yet, and nothing known: the skeleton. */
  isLoading: boolean;
  /** The server has answered; until then, cached rows may still be replaced. */
  isSynced: boolean;
  /** What an empty page says: none yet, or the load failed. */
  empty: { icon: ComponentType<GlyphProps>; title: string; body: string };
  /** For screen readers, while the skeleton shows: "Loading bookmarks". */
  loadingLabel: string;
  /** After the last card: the next page on its way. */
  footer?: ReactElement | null;
  onEndReached?: () => void;
  /** The card a notification opened on: scrolled to once placed. */
  targetKey?: string | undefined;
  onScrollBeginDrag?: () => void;
  /** Redraws the cards when it changes, as a lit card does. */
  extraData?: unknown;
};

/**
 * One tab of a card list (Bookmarks, Drafts & Sent), with its own scroll: its
 * sections and their cards, the skeleton until the list has placed them, and
 * the card-in-a-tray when there are none.
 */
export function CardListPage<T>({
  sections,
  keyOf,
  renderCard,
  isLoading,
  isSynced,
  empty,
  loadingLabel,
  footer = null,
  onEndReached,
  targetKey,
  onScrollBeginDrag,
  extraData,
}: CardListPageProps<T>): ReactElement {
  const listRef = useRef<LegendListRef>(null);
  // Once per page: `onReady` fires again for fresh data, when a skeleton would only flash.
  const [isListReady, setIsListReady] = useState(false);
  const markListReady = useCallback((): void => setIsListReady(true), []);
  const reduceMotion = useReducedMotion();
  const bottomInset = useSpacesTabBarHeight() + CARD_LIST_END_GAP;
  const { fontScale, width, height } = useWindowDimensions();
  const lineHeight = Math.ceil(TEXT_STEPS['body-sm'].lineHeight * fontScale);

  const entries = useMemo(
    () =>
      sections.flatMap((section, index): ListEntry<T>[] => [
        {
          type: 'section',
          key: `section:${section.key}`,
          label: section.label,
          detail: section.detail,
          tone: section.tone,
          icon: section.icon,
          height: (index === 0 ? CARD_SECTION_SPACE.first : CARD_SECTION_SPACE.rest) + lineHeight,
        },
        ...section.items.map((item): ListEntry<T> => ({ type: 'card', key: keyOf(item), item })),
      ]),
    [keyOf, lineHeight, sections],
  );

  /*
   * Cards animate only after the page's first change of keys once synced:
   * before that, cards settling from their estimated size into their measured
   * one, or server rows replacing cached ones, would slide. Adjusted during
   * render, as React recommends for state that follows props.
   */
  const keys = useMemo(() => entries.map(keyExtractor).join('|'), [entries]);
  const [syncedKeys, setSyncedKeys] = useState<string | null>(null);
  const [animates, setAnimates] = useState(false);
  if (!animates && isSynced) {
    if (syncedKeys === null) setSyncedKeys(keys);
    else if (keys !== syncedKeys) setAnimates(true);
  }

  const targetIndex = targetKey
    ? entries.findIndex(entry => entry.type === 'card' && entry.key === targetKey)
    : -1;
  // Once placed (and again per target, even at the same index); centred so the bottom bar never covers it.
  useEffect(() => {
    if (isListReady && targetIndex >= 0) {
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        animated: !reduceMotion,
        viewPosition: 0.5,
      });
    }
  }, [isListReady, reduceMotion, targetIndex, targetKey]);

  const renderItem = useCallback(
    ({ item }: { item: ListEntry<T> }): ReactElement =>
      item.type === 'section' ? (
        <SectionHeader entry={item} lineHeight={lineHeight} />
      ) : (
        <View className='px-3 pb-3'>{renderCard(item.item)}</View>
      ),
    [lineHeight, renderCard],
  );

  const emptyState = isLoading ? (
    <CardsSkeleton label={loadingLabel} />
  ) : (
    // ListEmpty pads more above itself than below; pb-6 evens it out, so it sits centred.
    <View className='flex-1 justify-center pb-6'>
      <ListEmpty
        icon={empty.icon}
        title={empty.title}
        body={empty.body}
        illustration={CardTrayIllustration}
      />
    </View>
  );

  return (
    <View className='flex-1'>
      <AnimatedLegendList
        ref={listRef}
        data={entries}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemType={getItemType}
        getFixedItemSize={getFixedItemSize}
        estimatedItemSize={CARD_ESTIMATED_HEIGHT}
        // A page is the window's width and nearly its height: the cards draw on the first pass rather than after the list has measured itself.
        estimatedListSize={{ width, height }}
        {...(animates ? { itemLayoutAnimation: ITEM_LAYOUT } : {})}
        ListEmptyComponent={emptyState}
        ListFooterComponent={footer}
        {...(onEndReached ? { onEndReached } : {})}
        showsVerticalScrollIndicator={false}
        extraData={extraData}
        {...(onScrollBeginDrag ? { onScrollBeginDrag } : {})}
        style={styles.fill}
        contentContainerStyle={{
          paddingBottom: bottomInset,
          flexGrow: entries.length === 0 ? 1 : undefined,
        }}
        onReady={markListReady}
      />
      {/* The list keeps its cards hidden until it has placed them; the skeleton stands in meanwhile. */}
      {!isListReady && entries.length > 0 ? (
        <View pointerEvents='none' className='absolute inset-0'>
          <CardsSkeleton label={loadingLabel} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * One text, the detail nested in it, rather than a row of two: a text sized
 * to its own words in a row can be laid out a hair narrower than it measured
 * and wrap, which cut "This week" to "This". Its box is the height the list
 * was told, with the text on its bottom padding.
 */
function SectionHeader({
  entry,
  lineHeight,
}: {
  entry: SectionEntry;
  lineHeight: number;
}): ReactElement {
  return (
    <View className='flex-row items-end gap-1.5 px-4 pb-2' style={{ height: entry.height }}>
      {entry.icon ? <SectionIcon icon={entry.icon} lineHeight={lineHeight} /> : null}
      <Text
        accessibilityRole='header'
        numberOfLines={1}
        className={cn(
          'flex-1 text-body-sm font-spaces-semibold',
          entry.tone === 'warning' && 'text-spaces-warning-soft-foreground',
          entry.tone === 'strong' && 'text-spaces-foreground',
          entry.tone === 'muted' && 'text-spaces-muted',
        )}
      >
        {entry.label}
        {entry.detail ? (
          <Text className='font-spaces-medium text-spaces-muted'>{`  ${entry.detail}`}</Text>
        ) : null}
      </Text>
    </View>
  );
}

/** Twin's sparkle before its heading, centred on the heading's line at any text size. */
function SectionIcon({
  icon,
  lineHeight,
}: {
  icon: ComponentType<GlyphProps>;
  lineHeight: number;
}): ReactElement {
  const Icon = icon;
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  return (
    <View className='justify-center' style={{ height: lineHeight }}>
      <Icon size={ICON_SIZE.sm} color={accent} />
    </View>
  );
}
