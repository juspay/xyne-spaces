import { useObserve, useValue } from '@legendapp/state/react';
import { useCallback, type ReactElement } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, {
  useAnimatedRef,
  useScrollOffset,
  type SharedValue,
} from 'react-native-reanimated';

import type { EmptyIllustrationName } from '@/src/components/ui/empty-state';
import { ScrollToTopButton } from '@/src/components/ui/scroll-to-top-button';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';

import { useFabClearance } from '@/src/features/quick-actions';
import { useScreenHeaderHeight } from '@/src/features/screen-header';
import { useReportTabReady } from '@/src/observability/logging/hooks/navigation/useReportTabReady';

import { CHANNEL_ROW_HEIGHT, SECTION_HEADER_HEIGHT } from '../constants';
import { useChannelRows } from '../hooks/use-channel-rows';
import type { ChannelFilter } from '../model/filter';
import type { ChannelGroup } from '../model/layout';
import { channelFilter$ } from '../state/filter-store';
import { channelGroups$ } from '../state/rows-store';
import { ChannelGroupView } from './channel-group';
import { ChannelsFilterBar } from './channels-filter-bar';

/** What each chip shows with no channels in it. */
const EMPTY: Record<
  ChannelFilter,
  { illustration: EmptyIllustrationName; title: string; body: string }
> = {
  all: {
    illustration: 'channels',
    title: 'No channels yet',
    body: 'Channels you join will show up here.',
  },
  unread: {
    illustration: 'allCaughtUp',
    title: 'All caught up',
    body: 'You have no unread channels.',
  },
  mentions: {
    illustration: 'activityMentions',
    title: 'No mentions',
    body: 'Channels where someone mentions you will appear here.',
  },
  starred: {
    illustration: 'starred',
    title: 'No starred channels',
    body: 'Star a channel to keep it within reach.',
  },
};

/** How many groups, from the first, start within `height` of the top of the list. */
function countOnScreen(groups: readonly ChannelGroup[], height: number): number {
  let above = 0;
  const first = groups.findIndex(group => {
    if (above >= height) return true;
    above += SECTION_HEADER_HEIGHT;
    if (!group.isCollapsed) above += group.channelIds.length * CHANNEL_ROW_HEIGHT;
    return false;
  });
  return first === -1 ? groups.length : first;
}

/**
 * The list is a plain scroller of groups rather than a virtualised flat list.
 *
 * A group folds by animating its own height, which needs the group to be a
 * component of its own with its rows inside it; a recycling list only knows
 * flat items. Each group draws only its rows near the screen, see `Rows`.
 */
export function ChannelsList({
  scrollOffset,
}: {
  scrollOffset: SharedValue<number>;
}): ReactElement {
  const { isEmpty } = useChannelRows();
  const filter = useValue(channelFilter$);
  const groups = useValue(channelGroups$);
  const { height } = useWindowDimensions();
  const onScreen = countOnScreen(groups, height);
  const bottomInset = useFabClearance();
  // The header floats over the list, so the first row starts below it.
  const headerHeight = useScreenHeaderHeight();

  const scrollRef = useAnimatedRef<Animated.ScrollView>();

  // Tracked on the UI thread; the header and the button read it.
  useScrollOffset(scrollRef, scrollOffset);
  const scrollToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [scrollRef]);

  // A new filter is a new list, so it starts at the top.
  useObserve(channelFilter$, () => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  });

  // Channels has no spinner: empty and populated both count as ready.
  useReportTabReady('channels', true);

  const hasRows = groups.some(group => group.channelIds.length > 0 || group.kind === 'section');
  const showEmpty = isEmpty || !hasRows;

  return (
    <View className='flex-1 bg-spaces-background'>
      <Animated.ScrollView
        ref={scrollRef}
        keyboardDismissMode='on-drag'
        keyboardShouldPersistTaps='handled'
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: showEmpty ? 1 : undefined,
          paddingTop: headerHeight,
          paddingBottom: bottomInset,
        }}
      >
        {/* Held to its own height: a scroller grows by default, and the content
            grows when empty so the empty state can centre in it. */}
        <View>
          <ChannelsFilterBar />
        </View>
        {groups.map((group, index) => (
          <ChannelGroupView
            key={group.id}
            group={group}
            startsOnScreen={index < onScreen}
            scrollOffset={scrollOffset}
          />
        ))}
        {showEmpty ? <ListEmpty {...EMPTY[filter]} /> : null}
      </Animated.ScrollView>
      <ScrollToTopButton offset={scrollOffset} onPress={scrollToTop} topInset={headerHeight} />
    </View>
  );
}
