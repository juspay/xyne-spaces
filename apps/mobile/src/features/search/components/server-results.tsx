import { LegendList } from '@legendapp/list/react-native';
import { useCallback, useMemo, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import type { DisplaySearchResult } from '@/src/types/search';
import { SearchGlyph } from '@/src/ui/icons';
import { buildSearchHighlightSegments } from '@/src/utils/searchHighlight';

import { ResultsSkeleton } from './results-skeleton';

/** What a tab calls its results, for the empty and idle states. */
export type ResultsWording = {
  idleTitle: string;
  idleBody: string;
  /** "No messages", "No files". */
  noneTitle: string;
};

type ServerResultsProps = {
  results: SearchResults;
  query: string;
  contentTop: number;
  wording: ResultsWording;
  estimatedItemSize: number;
  /** Stable across renders: a row per hit. */
  renderRow: (result: DisplaySearchResult) => ReactElement;
};

/**
 * One server-searched tab's hits, a page at a time: the skeleton while the
 * first page loads, the next page as the end comes near, and the states with
 * nothing to show. While the next query loads, the last one's hits stay up, so
 * typing never empties the list.
 */
export function ServerResults({
  results,
  query,
  contentTop,
  wording,
  estimatedItemSize,
  renderRow,
}: ServerResultsProps): ReactElement {
  const { bottom } = useSafeAreaInsets();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const { status, data, error, retry, loadMore, isFetchingMore } = results;

  const renderItem = useCallback(
    ({ item }: { item: DisplaySearchResult }): ReactElement => renderRow(item),
    [renderRow],
  );

  const empty = useMemo((): ReactElement | null => {
    if (status === 'idle') {
      return (
        <EmptyRoom>
          <ListEmpty icon={SearchGlyph} title={wording.idleTitle} body={wording.idleBody} />
        </EmptyRoom>
      );
    }
    if (status === 'loading') return <ResultsSkeleton />;
    if (status === 'error') {
      return (
        <EmptyRoom>
          <ListEmpty icon={SearchGlyph} title='Search failed' body={error?.message ?? ''} />
          {error?.retryable ? (
            <Pressable accessibilityRole='button' onPress={retry} hitSlop={8} style={styles.retry}>
              <Text className='text-body-sm font-spaces-medium text-spaces-link'>Try again</Text>
            </Pressable>
          ) : null}
        </EmptyRoom>
      );
    }
    return (
      <EmptyRoom>
        <ListEmpty
          icon={SearchGlyph}
          title={wording.noneTitle}
          body={
            query.trim() === ''
              ? 'Nothing matches these filters.'
              : `Nothing matches "${query.trim()}".`
          }
        />
      </EmptyRoom>
    );
  }, [error, query, retry, status, wording]);

  return (
    <LegendList
      data={data as DisplaySearchResult[]}
      renderItem={renderItem}
      keyExtractor={resultKey}
      estimatedItemSize={estimatedItemSize}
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
      contentContainerStyle={[
        { paddingTop: contentTop, paddingBottom: bottom + 24 },
        data.length === 0 && styles.grow,
      ]}
    />
  );
}

/**
 * Centres a state with nothing to show in the space under the header. The
 * list's content must grow to fill the list (`styles.grow`) for this to have
 * room to centre in.
 */
export function EmptyRoom({ children }: { children: ReactNode }): ReactElement {
  return <View style={styles.room}>{children}</View>;
}

function resultKey(result: DisplaySearchResult): string {
  return result.id;
}

/** Text with what matched in the accent, the rest in the style around it. */
export function Highlighted({
  text,
  query,
  className,
  lines,
}: {
  text: string;
  query: string;
  className: string;
  lines: number;
}): ReactElement {
  const segments = useMemo(() => buildSearchHighlightSegments(text, query), [query, text]);
  return (
    <Text numberOfLines={lines} className={className}>
      {segments.map((segment, index) => (
        <Text
          key={index}
          {...(segment.highlighted ? { className: 'font-spaces-medium text-spaces-accent' } : {})}
        >
          {segment.text}
        </Text>
      ))}
    </Text>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  // ListEmpty pads 48 above itself and 24 below; 24 more below centres what it shows.
  room: { flex: 1, justifyContent: 'center', paddingBottom: 24 },
  more: { paddingVertical: 16, alignItems: 'center' },
  retry: { alignSelf: 'center', marginTop: 4 },
});
