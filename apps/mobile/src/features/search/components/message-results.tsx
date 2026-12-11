import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { memo, useCallback, useMemo, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import { ListLine } from '@/src/features/conversation/components/channel-lists/list-line';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { formatSearchResultTimestamp } from '@/src/features/global-search/utils/format-search-timestamp';
import type { DisplaySearchResult } from '@/src/types/search';
import { HashGlyph, SearchGlyph } from '@/src/ui/icons';
import { buildSearchHighlightSegments } from '@/src/utils/searchHighlight';

import { useMessageLabels, type MessageLabels } from '../hooks/use-message-labels';
import { ResultsSkeleton } from './results-skeleton';

const FACE_SIZE = 40;

type MessageResultsProps = {
  results: SearchResults;
  query: string;
  contentTop: number;
  onOpen: (result: DisplaySearchResult) => void;
};

/**
 * Messages found by the server, a page at a time: who said it, where and when,
 * and the words that matched. While the next query loads, the last one's hits
 * stay up, so typing never empties the list.
 */
export function MessageResults({
  results,
  query,
  contentTop,
  onOpen,
}: MessageResultsProps): ReactElement {
  const { bottom } = useSafeAreaInsets();
  const listRef = useRef<LegendListRef>(null);
  const muted = useCSSVariable(cssVar('muted')) as string;
  const { status, data, error, retry, loadMore, isFetchingMore } = results;
  const labels = useMessageLabels();

  const renderItem = useCallback(
    ({ item }: { item: DisplaySearchResult }): ReactElement => (
      <MessageRow result={item} query={query} labels={labels} onOpen={onOpen} />
    ),
    [labels, onOpen, query],
  );

  const empty = useMemo((): ReactElement | null => {
    if (status === 'idle') {
      return (
        <ListEmpty
          icon={SearchGlyph}
          title='Search messages'
          body='Type to find messages in the channels and chats you are in.'
        />
      );
    }
    if (status === 'loading') return <ResultsSkeleton />;
    if (status === 'error') {
      return (
        <View>
          <ListEmpty icon={SearchGlyph} title='Search failed' body={error?.message ?? ''} />
          {error?.retryable ? (
            <Pressable accessibilityRole='button' onPress={retry} hitSlop={8} style={styles.retry}>
              <Text className='text-[15px] text-spaces-read-more'>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      );
    }
    return (
      <ListEmpty
        icon={SearchGlyph}
        title='No messages'
        body={
          query.trim() === ''
            ? 'Nothing matches these filters.'
            : `Nothing matches "${query.trim()}".`
        }
      />
    );
  }, [error, query, retry, status]);

  return (
    <LegendList
      ref={listRef}
      data={data as DisplaySearchResult[]}
      renderItem={renderItem}
      keyExtractor={resultKey}
      estimatedItemSize={88}
      recycleItems
      onEndReached={loadMore}
      onEndReachedThreshold={0.5}
      keyboardDismissMode='on-drag'
      keyboardShouldPersistTaps='handled'
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={empty}
      ListFooterComponent={
        isFetchingMore ? (
          <View style={styles.more}>
            <ActivityIndicator color={muted} />
          </View>
        ) : null
      }
      style={styles.fill}
      contentContainerStyle={{ paddingTop: contentTop, paddingBottom: bottom + 24 }}
    />
  );
}

function resultKey(result: DisplaySearchResult): string {
  return result.id;
}

const MessageRow = memo(function MessageRow({
  result,
  query,
  labels,
  onOpen,
}: {
  result: DisplaySearchResult;
  query: string;
  labels: MessageLabels;
  onOpen: (result: DisplaySearchResult) => void;
}): ReactElement {
  const surface = useCSSVariable(cssVar('surface')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const context = result.searchContext;
  const sender = labels.sender(context?.senderId, context?.senderName || result.title);
  const when = formatSearchResultTimestamp({
    createdAtTimestamp: context?.createdAtTimestamp,
    metadataTimestamp: result.metadata.timestamp,
  });
  const text = result.context || result.subtitle;
  const segments = useMemo(() => buildSearchHighlightSegments(text, query), [query, text]);

  return (
    <ListLine
      alignTop
      leading={
        context?.senderId ? (
          <PersonFace userId={context.senderId} size={FACE_SIZE} radius={FACE_SIZE / 2} />
        ) : (
          <View style={[styles.tile, { backgroundColor: surface }]}>
            <HashGlyph size={20} color={foreground} />
          </View>
        )
      }
      title={sender}
      {...(when
        ? {
            titleAside: <Text className='text-[13px] text-spaces-subtle'>{when}</Text>,
          }
        : {})}
      onPress={() => onOpen(result)}
    >
      {/* What matched in the accent, the rest of the message muted around it. */}
      <Text numberOfLines={2} className='mt-0.5 text-[14px] leading-5 text-spaces-muted'>
        {segments.map((segment, index) => (
          <Text
            key={index}
            {...(segment.highlighted ? { className: 'font-medium text-spaces-read-more' } : {})}
          >
            {segment.text}
          </Text>
        ))}
      </Text>
    </ListLine>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  more: { paddingVertical: 16, alignItems: 'center' },
  retry: { alignSelf: 'center', marginTop: 4 },
  tile: {
    width: FACE_SIZE,
    height: FACE_SIZE,
    borderRadius: FACE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
