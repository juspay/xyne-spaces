import { type LegendListRef } from '@legendapp/list/react-native';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useCallback, useMemo, useRef, type ReactElement } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useUniwind } from 'uniwind';

import { EMPTY_STATE_BOTTOM_INSET, ListEmptyState } from '@/src/components/ui/empty-state';
import { useAuth } from '@/src/contexts/AuthContext';
import { ActivityBodyEnvironment } from '@/src/features/activity/components/activity-body';
import { useScreenHeaderHeight } from '@/src/features/screen-header';
import { useAllThreadsScreenModel } from '@/src/hooks/useAllThreadsScreenModel';
import { useFabClearance } from '@/src/features/quick-actions';
import { ScrollToTopButton } from '@/src/components/ui/scroll-to-top-button';
import type { ConversationParticipantRow } from '@/src/utils/threadsSnapshotCache';

import { useThreadActions } from '../hooks/use-thread-actions';
import { ThreadCard } from './thread-card';

const keyExtractor = (row: ConversationParticipantRow): string => row.id;

/**
 * The threads you follow, newest reply first, each as a card with its context.
 * Pages through the same model the classic list uses.
 */
export function ThreadsListView(): ReactElement {
  const { user } = useAuth();
  const selfId = user?.user_id ?? '';
  const { theme } = useUniwind();
  const headerHeight = useScreenHeaderHeight();
  const bottomInset = useFabClearance();

  const { rows, loadMore, hasMore, isLoading } = useAllThreadsScreenModel(selfId);
  const { unfollowed, markRead, unfollow } = useThreadActions();
  const visibleRows = useMemo(
    () => (unfollowed.size === 0 ? rows : rows.filter(row => !unfollowed.has(row.conversationId))),
    [rows, unfollowed],
  );

  const listRef = useRef<LegendListRef>(null);
  const scrollOffset = useSharedValue(0);
  const sharedValues = useMemo(() => ({ scrollOffset }), [scrollOffset]);
  const scrollToTop = useCallback(() => {
    listRef.current?.scrollToOffset?.({ offset: 0, animated: true });
  }, []);

  const handleEndReached = useCallback(() => {
    if (hasMore) loadMore();
  }, [hasMore, loadMore]);

  const renderItem = useCallback(
    ({ item }: { item: ConversationParticipantRow }): ReactElement => (
      <ThreadCard row={item} selfId={selfId} markRead={markRead} unfollow={unfollow} />
    ),
    [markRead, selfId, unfollow],
  );

  if (isLoading && visibleRows.length === 0) {
    return (
      <View className='flex-1 items-center justify-center' style={{ paddingTop: headerHeight }}>
        <ActivityIndicator size='large' />
      </View>
    );
  }

  if (visibleRows.length === 0) {
    return (
      <ListEmptyState
        illustration='threads'
        title='No threads yet'
        subtitle='Threads you start, reply to or are mentioned in show up here.'
        insetTop={headerHeight}
        insetBottom={EMPTY_STATE_BOTTOM_INSET}
      />
    );
  }

  return (
    <ActivityBodyEnvironment>
      <View className='flex-1'>
        <AnimatedLegendList
          ref={listRef}
          sharedValues={sharedValues}
          data={visibleRows}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          estimatedItemSize={320}
          recycleItems
          drawDistance={640}
          // Recycled cards keep their resolved colours; a theme switch must redraw them.
          extraData={theme}
          ListFooterComponent={
            hasMore ? (
              <View className='items-center py-4'>
                <ActivityIndicator size='small' />
              </View>
            ) : null
          }
          onEndReached={handleEndReached}
          onEndReachedThreshold={0.5}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingTop: headerHeight + 8, paddingBottom: bottomInset }}
        />
        <ScrollToTopButton offset={scrollOffset} onPress={scrollToTop} topInset={headerHeight} />
      </View>
    </ActivityBodyEnvironment>
  );
}
