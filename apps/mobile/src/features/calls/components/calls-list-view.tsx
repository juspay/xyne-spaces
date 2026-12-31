import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { type LegendListRef } from '@legendapp/list/react-native';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Text,
  View,
  useWindowDimensions,
  type ViewInstance,
} from 'react-native';
import { type SharedValue } from 'react-native-reanimated';
import { useUniwind } from 'uniwind';

import { ListEmptyState } from '@/src/components/ui/empty-state';
import { ScrollToTopButton } from '@/src/components/ui/scroll-to-top-button';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import { useFabClearance } from '@/src/features/quick-actions';
import { useScreenHeaderHeight } from '@/src/features/screen-header';
import { useCalls } from '@/src/hooks/useCalls';
import { useDeferredLiveData } from '@/src/hooks/useDeferredLiveData';
import { useTabPageIsFocused } from '@/src/hooks/useTabPageFocus';
import { useZero } from '@/src/hooks/useZero';
import { useReportTabReady } from '@/src/observability/logging/hooks/navigation/useReportTabReady';
import type { CallDisplayData } from '@/src/types/calls';
import { useIsDark } from '@/src/design-system';
import { cn } from '@/src/utils/cn';
import { mutators } from '@/src/zero/mutators';

import { openNewCallScreen } from '../open-new-call';
import { openScheduleCallScreen } from '../open-schedule-call';
import { useNow } from '../hooks/use-now';
import { buildCallsList, type CallsFilter, type CallsListItem } from '../model/calls-list';
import { CallTray } from './call-tray';
import { CallRow } from './call-row';
import { CallsActions } from './calls-actions';
import { EarlierHeader } from './earlier-header';
import { LiveCallCard } from './live-call-card';
import { NextCallCard } from './next-call-card';

const keyExtractor = (item: CallsListItem): string => item.key;
const getItemType = (item: CallsListItem): string => item.type;

const EMPTY_CONTENT = {
  all: {
    illustration: 'callsAll',
    title: 'No calls yet',
    subtitle: 'Start a conversation by making your first call.',
  },
  missed: {
    illustration: 'callsMissed',
    title: 'No missed calls',
    subtitle: "You haven't missed any calls. All caught up!",
  },
  recorded: {
    illustration: 'callsRecorded',
    title: 'No recorded calls',
    subtitle: 'Calls you record show up here, with their notes.',
  },
} as const;

/**
 * The empty state, centred in the room left between the filter above it and
 * the tab bar: a list row has no height of its own to centre in, so it takes
 * what is left of the window below where it starts. Where it starts is read in
 * the list's content, not the window (the window position moves with the
 * scroll), and read again whenever the rows above it change (`above`), which
 * moves it without resizing it. The list pads its end by the tab bar while
 * this shows, so the two add up to the window and nothing scrolls.
 */
function CallsEmpty({
  filter,
  above,
  scrollOffset,
}: {
  filter: CallsFilter;
  above: string;
  scrollOffset: SharedValue<number>;
}): ReactElement {
  const { height } = useWindowDimensions();
  const tabBarHeight = useSpacesTabBarHeight();
  const ref = useRef<ViewInstance>(null);
  const [top, setTop] = useState<number | null>(null);
  const measure = useCallback(
    () => ref.current?.measureInWindow((_x, y) => setTop(y + scrollOffset.get())),
    [scrollOffset],
  );
  useEffect(() => {
    const frame = requestAnimationFrame(measure);
    return (): void => cancelAnimationFrame(frame);
  }, [above, measure]);
  return (
    <View
      ref={ref}
      onLayout={measure}
      style={top === null ? undefined : { minHeight: height - tabBarHeight - top }}
    >
      <ListEmptyState {...EMPTY_CONTENT[filter]} />
    </View>
  );
}

/**
 * The Calls list: live calls, the next scheduled one, then earlier calls by
 * day. Loads like the classic screen does, after first layout, through
 * `useCalls` on its All tab, and filters earlier calls itself.
 */
export function CallsListView({
  scrollOffset,
}: {
  scrollOffset: SharedValue<number>;
}): ReactElement {
  const router = useRouter();
  const zero = useZero();
  const { theme } = useUniwind();
  const isDark = useIsDark();
  const isFocused = useTabPageIsFocused();
  const headerHeight = useScreenHeaderHeight();
  const bottomInset = useFabClearance();

  const [hasFirstLayout, setHasFirstLayout] = useState(false);
  const liveDataEnabled = useDeferredLiveData({
    name: 'calls',
    screen: 'calls',
    screenReady: hasFirstLayout && isFocused,
    hasInitialData: false,
    delayMs: 900,
    noInitialDataDelayMs: 0,
  });

  const { calls, upcomingCalls, isLoading, isFetchingMore, hasMore, loadMore, handleCallRowClick } =
    useCalls({ liveDataEnabled });
  useReportTabReady('calls', !isLoading);

  // Opening the tab reads every missed call, as the classic screen does. On
  // the next task, off the tab-press frame: what `runAfterInteractions` has
  // done since React Native 0.80, without the API 0.88 removes.
  useEffect(() => {
    if (!isFocused || !liveDataEnabled) return;
    const id = setImmediate(() => {
      void zero.mutate(mutators.activities.markMissedCallsAsRead({}));
    });
    return (): void => clearImmediate(id);
  }, [isFocused, liveDataEnabled, zero]);

  const now = useNow(isFocused);
  const [filter, setFilter] = useState<CallsFilter>('all');
  const items = useMemo(
    () => buildCallsList({ calls, upcoming: upcomingCalls, filter, now }),
    [calls, upcomingCalls, filter, now],
  );

  /** The rows over the empty state, if one shows: when they change, it has moved. */
  const isEmpty = items.some(item => item.type === 'empty');
  const rowsAbove = useMemo(
    () =>
      items
        .filter(item => item.type !== 'empty')
        .map(item => item.key)
        .join('|'),
    [items],
  );
  const tabBarHeight = useSpacesTabBarHeight();

  const [selectedCall, setSelectedCall] = useState<CallDisplayData | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const openNewCall = useCallback(() => {
    openNewCallScreen(router);
  }, [router]);
  const openSchedule = useCallback(() => {
    openScheduleCallScreen(router);
  }, [router]);

  // A finished call opens its detail screen (summary, transcript, recording);
  // a live or scheduled one opens the sheet with Join and its link.
  const openCall = useCallback(
    (call: CallDisplayData) => {
      if (!call.isActive && !call.isScheduled) {
        router.push({ pathname: '/call-detail/[callId]', params: { callId: call.id } });
        return;
      }
      setSelectedCall(call);
      setIsDetailsOpen(true);
    },
    [router],
  );

  const listRef = useRef<LegendListRef>(null);
  const sharedValues = useMemo(() => ({ scrollOffset }), [scrollOffset]);
  const scrollToTop = useCallback(() => {
    listRef.current?.scrollToOffset?.({ offset: 0, animated: true });
  }, []);

  const handleFilterChange = useCallback((next: CallsFilter) => {
    setFilter(next);
  }, []);

  const handleEndReached = useCallback(() => {
    if (!isFetchingMore && hasMore) loadMore();
  }, [hasMore, isFetchingMore, loadMore]);

  const renderItem = useCallback(
    ({ item }: { item: CallsListItem }): ReactElement | null => {
      switch (item.type) {
        case 'actions':
          return <CallsActions onNewCall={openNewCall} onSchedule={openSchedule} />;
        case 'label':
          return (
            <Text
              accessibilityRole='header'
              className='px-4 pb-2 pt-[18px] text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
            >
              {item.label}
            </Text>
          );
        case 'live':
          return (
            <LiveCallCard
              call={item.call}
              now={now}
              onPress={openCall}
              onJoin={handleCallRowClick}
            />
          );
        case 'next':
          return <NextCallCard calls={item.calls} now={now} onPress={openCall} />;
        case 'earlier-header':
          return <EarlierHeader filter={filter} onFilterChange={handleFilterChange} />;
        case 'day':
          return (
            <Text
              accessibilityRole='header'
              className={cn(
                'pb-1 text-body-sm font-spaces-medium text-spaces-muted',
                isDark ? 'px-4 pt-2.5' : 'px-8 pb-2 pt-3.5',
              )}
            >
              {item.label}
            </Text>
          );
        case 'row':
          return (
            <CallRow
              call={item.call}
              first={item.first}
              last={item.last}
              onPress={openCall}
              onCallBack={handleCallRowClick}
            />
          );
        case 'empty':
          return isLoading ? (
            <View className='items-center justify-center py-16'>
              <ActivityIndicator size='large' />
            </View>
          ) : (
            <CallsEmpty filter={item.filter} above={rowsAbove} scrollOffset={scrollOffset} />
          );
      }
    },
    [
      filter,
      handleCallRowClick,
      handleFilterChange,
      isDark,
      isLoading,
      now,
      openCall,
      openNewCall,
      openSchedule,
      rowsAbove,
      scrollOffset,
    ],
  );

  const footer = useMemo(
    () =>
      isFetchingMore ? (
        <View className='items-center py-4'>
          <ActivityIndicator size='small' />
        </View>
      ) : null,
    [isFetchingMore],
  );

  return (
    <View className='flex-1' onLayout={() => setHasFirstLayout(true)}>
      <AnimatedLegendList
        ref={listRef}
        sharedValues={sharedValues}
        data={items}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemType={getItemType}
        estimatedItemSize={68}
        recycleItems
        drawDistance={320}
        // Recycled rows keep their resolved colours; a theme switch must redraw them.
        extraData={`${theme}:${filter}:${now}:${isLoading}`}
        ListFooterComponent={footer}
        onEndReached={handleEndReached}
        onEndReachedThreshold={0.5}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: headerHeight,
          paddingBottom: isEmpty ? tabBarHeight : bottomInset,
        }}
      />
      <ScrollToTopButton offset={scrollOffset} onPress={scrollToTop} topInset={headerHeight} />

      <CallTray call={selectedCall} open={isDetailsOpen} onOpenChange={setIsDetailsOpen} />
    </View>
  );
}
