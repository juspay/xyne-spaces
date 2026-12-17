import { observable, type Observable } from '@legendapp/state';
import { useObservable, useObserveEffect } from '@legendapp/state/react';
import type { LegendListRef } from '@legendapp/list/react-native';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import type { Bookmark as BookmarkRow } from '@xyne/shared';
import { addDays } from 'date-fns';
import { router, useLocalSearchParams } from 'expo-router';
import { Bookmark, Check, Clock, CloudOff } from 'lucide-react-native';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, {
  LinearTransition,
  ReduceMotion,
  useReducedMotion,
} from 'react-native-reanimated';

import { DURATION, TEXT_STEPS } from '@/src/design-system';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import { ReminderTray } from '@/src/features/conversation/components/trays/reminder-tray';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { useSkeletonPulse } from '@/src/features/conversation/hooks/use-skeleton-pulse';
import { scheduleDateLabel } from '@/src/features/conversation/model/schedule-time';
import { ScreenHeader, useScreenHeaderHeight } from '@/src/features/screen-header';
import { useQuery } from '@/src/hooks/useQuery';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { FilterBar, type FilterBarOption } from '@/src/ui/filter-bar';
import type { GlyphProps } from '@/src/ui/icons';
import { Pager } from '@/src/ui/pager';
import { cn } from '@/src/utils/cn';
import { queries } from '@/src/zero/queries';

import {
  countBookmarks,
  splitBookmarks,
  type BookmarkGroup,
  type BookmarkSection,
  type BookmarkView,
} from '../bookmark-utils';
import {
  BOOKMARK_CARD_ESTIMATED_HEIGHT,
  BOOKMARK_LIST_END_GAP,
  BOOKMARK_SECTION_SPACE,
} from '../constants';
import { useBookmarkMutations } from '../hooks/use-bookmark-mutations';
import {
  BookmarkCard,
  BookmarkCardPlaceholder,
  showReminderSetToast,
  type OpenReminderTray,
  type PlaceholderWidths,
} from './bookmark-card';
import { BookmarksEmptyIllustration } from './bookmarks-empty-illustration';

/**
 * Which tab is open. Module-level, as the DMs filter is: the chips and the
 * pager both need it without either owning the other, and coming back to the
 * screen finds the same tab.
 */
const bookmarkView$ = observable<BookmarkView>('saved');

const setBookmarkView = (view: BookmarkView): void => bookmarkView$.set(view);

const VIEWS: readonly BookmarkView[] = ['saved', 'reminders', 'completed'];

const TABS: Record<BookmarkView, { label: string; icon: ComponentType<GlyphProps> }> = {
  saved: {
    label: 'Saved',
    icon: Bookmark,
  },
  reminders: {
    label: 'Reminders',
    icon: Clock,
  },
  completed: {
    label: 'Completed',
    icon: Check,
  },
};

const GROUP_LABELS: Record<BookmarkGroup, string> = {
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  later: 'Later',
  thisWeek: 'This week',
  earlier: 'Earlier',
};

const EMPTY: Record<BookmarkView, { title: string; body: string }> = {
  saved: { title: 'No bookmarks yet', body: 'Long press a message and tap Add bookmark.' },
  reminders: { title: 'No reminders', body: 'Long press a message and tap Remind me.' },
  completed: { title: 'Nothing done yet', body: 'Reminders you mark as done show up here.' },
};

/** Nothing loaded and the sync failed: not "none yet", which only the server's answer can say. */
const LOAD_FAILED = {
  title: "Couldn't load bookmarks",
  body: 'Check your connection. They show up here once Spaces reconnects.',
};

/**
 * Cards close up over one that leaves, and open for one that arrives. Only
 * once a page's bookmarks have changed: before that, cards settling from their
 * estimated size into their measured one would slide.
 */
const ITEM_LAYOUT = LinearTransition.duration(DURATION.normal).reduceMotion(ReduceMotion.System);

type ListEntry =
  | {
      type: 'section';
      key: string;
      label: string;
      detail: string;
      tone: 'warning' | 'strong' | 'muted';
      /** Fixed, so the list places what follows before drawing it. */
      height: number;
    }
  | { type: 'card'; key: string; bookmark: BookmarkRow };

// Native and list views outside Uniwind's mapping take this rather than `flex-1`.
const styles = StyleSheet.create({ fill: { flex: 1 } });

const keyExtractor = (entry: ListEntry): string => entry.key;
const getItemType = (entry: ListEntry): string => entry.type;
// Headers are sized up front; cards are measured.
const getFixedItemSize = (entry: ListEntry): number | undefined =>
  entry.type === 'section' ? entry.height : undefined;

/** The tray's message, its title, and the bookmark as it was, for the toast's Undo. */
type ReminderTrayState = { target: MessageActionsTarget; title: string; previous: BookmarkRow };

/**
 * Bookmarks in the new design: Saved, Reminders and Completed, each bookmark
 * in exactly one, grouped by when, as the same card. The chips stay put under
 * the header while the tabs swipe beneath them. Remind me and Change reminder
 * open the conversation's reminder tray.
 */
export function BookmarksScreen(): ReactElement {
  const { userID } = useAuthContextValues();
  const [rows, details] = useQuery(queries.userBookmarks());
  const now = useNow();
  const headerHeight = useScreenHeaderHeight();
  const { rewrite } = useBookmarkMutations();
  const [tray, setTray] = useState<ReminderTrayState | null>(null);
  const { messageId: messageIdParam } = useLocalSearchParams<{ messageId?: string | string[] }>();
  const messageId = Array.isArray(messageIdParam) ? messageIdParam[0] : messageIdParam;

  /*
   * A reminder notification opens on the tab its reminder is in, with its card
   * lit. The tab is chosen before the first render, so the pager starts there
   * rather than sliding to it; then the param is cleared, so the next
   * notification, even for the same message, is a change that moves a screen
   * already up along too, and lights its own card.
   */
  const [targetId, setTargetId] = useState(() => {
    if (messageId) setBookmarkView('reminders');
    return messageId;
  });
  useEffect(() => {
    if (!messageId) return;
    setBookmarkView('reminders');
    setTargetId(messageId);
    router.setParams({ messageId: undefined });
  }, [messageId]);
  // Lit until the user moves on: scrolls Reminders, or leaves it for another tab.
  const clearTarget = useCallback((): void => setTargetId(undefined), []);
  useObserveEffect(
    () => bookmarkView$.get(),
    ({ value }) => {
      if (value !== 'reminders') clearTarget();
    },
  );

  const split = useMemo(() => splitBookmarks(rows, now), [now, rows]);
  const isLoading = details.type === 'unknown' && rows.length === 0;
  const isSynced = details.type === 'complete';
  const loadFailed = details.type === 'error' && rows.length === 0;
  const hasOverdue = split.reminders.some(section => section.group === 'overdue');
  const counts$ = useObservable(
    () => ({
      saved: countBookmarks(split.saved),
      reminders: countBookmarks(split.reminders),
      completed: countBookmarks(split.completed),
    }),
    [split],
  );

  const openTray = useCallback<OpenReminderTray>(
    (target, title, previous) => setTray({ target, title, previous }),
    [],
  );
  const closeTray = useCallback((): void => setTray(null), []);

  const renderPage = useCallback(
    (view: BookmarkView): ReactElement => (
      <BookmarksPage
        view={view}
        sections={split[view]}
        now={now}
        isLoading={isLoading}
        isSynced={isSynced}
        loadFailed={loadFailed}
        currentUserId={userID}
        onRemind={openTray}
        {...(view === 'reminders' ? { targetId, onTargetSeen: clearTarget } : {})}
      />
    ),
    [clearTarget, isLoading, isSynced, loadFailed, now, openTray, split, targetId, userID],
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The pages are what the header and the bottom bar blur; the header floats over them. */}
      <BlurTarget style={styles.fill}>
        <View className='flex-1' style={{ paddingTop: headerHeight }}>
          <BookmarksTabs counts$={counts$} hasOverdue={hasOverdue} />
          <Pager
            ids={VIEWS}
            active$={bookmarkView$}
            onSelect={setBookmarkView}
            renderPage={renderPage}
          />
        </View>
      </BlurTarget>
      <ScreenHeader title='Bookmarks' searchTab='messages' />
      {tray ? (
        <ReminderTray
          target={tray.target}
          title={tray.title}
          bookmark={tray.previous}
          onClosed={closeTray}
          onSet={remindAt =>
            showReminderSetToast(remindAt, () =>
              rewrite(tray.previous.entityId, tray.previous.metadata),
            )
          }
        />
      ) : null}
    </View>
  );
}

/** The chips, with a dot on Reminders while any is overdue. */
function BookmarksTabs({
  counts$,
  hasOverdue,
}: {
  counts$: Observable<Record<BookmarkView, number>>;
  hasOverdue: boolean;
}): ReactElement {
  const options = useMemo<readonly FilterBarOption<BookmarkView>[]>(
    () =>
      VIEWS.map(id => ({
        id,
        label: TABS[id].label,
        icon: TABS[id].icon,
        showsCount: true,
        alert: id === 'reminders' && hasOverdue ? 'Overdue' : undefined,
      })),
    [hasOverdue],
  );

  // A View, not a fragment: FilterBar's ScrollView grows by default and would share the pager's height.
  return (
    <View>
      <FilterBar
        filters={options}
        active$={bookmarkView$}
        counts$={counts$}
        onSelect={setBookmarkView}
      />
    </View>
  );
}

type BookmarksPageProps = {
  view: BookmarkView;
  sections: BookmarkSection[];
  now: number;
  isLoading: boolean;
  /** The server has answered; until then, cached rows may still be replaced. */
  isSynced: boolean;
  /** The sync failed before any bookmark arrived. */
  loadFailed: boolean;
  currentUserId: string;
  onRemind: OpenReminderTray;
  /** The message a notification opened on: its card is scrolled to and lit. */
  targetId?: string | undefined;
  /** The user has moved on from the lit card. */
  onTargetSeen?: () => void;
};

type SectionEntry = Extract<ListEntry, { type: 'section' }>;

/** Beside a header: how many are overdue, or the day Today and Tomorrow's reminders fall on. */
const sectionDetail = (view: BookmarkView, section: BookmarkSection, now: number): string => {
  if (section.group === 'overdue') return String(section.bookmarks.length);
  if (view !== 'reminders') return '';
  if (section.group === 'today') return scheduleDateLabel(new Date(now));
  if (section.group === 'tomorrow') return scheduleDateLabel(addDays(now, 1));
  return '';
};

/** Overdue warns; reminders' days read strong; Saved and Completed's dates sit back. */
const sectionTone = (view: BookmarkView, group: BookmarkGroup): SectionEntry['tone'] => {
  if (group === 'overdue') return 'warning';
  return view === 'reminders' ? 'strong' : 'muted';
};

/** One tab's list, with its own scroll. */
const BookmarksPage = memo(function BookmarksPage({
  view,
  sections,
  now,
  isLoading,
  isSynced,
  loadFailed,
  currentUserId,
  onRemind,
  targetId,
  onTargetSeen,
}: BookmarksPageProps): ReactElement {
  const listRef = useRef<LegendListRef>(null);
  /*
   * Set the first time the list has laid out and placed its items, once per
   * page: it can start again for fresh data, but by then the page is in use
   * and a skeleton would be a flash, not a stand-in.
   */
  const [isListReady, setIsListReady] = useState(false);
  const markListReady = useCallback((): void => setIsListReady(true), []);
  const reduceMotion = useReducedMotion();
  const bottomInset = useSpacesTabBarHeight() + BOOKMARK_LIST_END_GAP;
  const { fontScale, width, height } = useWindowDimensions();
  const lineHeight = Math.ceil(TEXT_STEPS['body-sm'].lineHeight * fontScale);

  const entries = useMemo(
    () =>
      sections.flatMap((section, index): ListEntry[] => [
        {
          type: 'section',
          key: `section:${section.group}`,
          label: GROUP_LABELS[section.group],
          detail: sectionDetail(view, section, now),
          tone: sectionTone(view, section.group),
          height:
            (index === 0 ? BOOKMARK_SECTION_SPACE.first : BOOKMARK_SECTION_SPACE.rest) + lineHeight,
        },
        ...section.bookmarks.map((bookmark): ListEntry => ({
          type: 'card',
          key: bookmark.id,
          bookmark,
        })),
      ]),
    [lineHeight, now, sections, view],
  );

  /*
   * The layout animation waits for the page's first change of bookmarks once
   * the server has answered: by the keys, so the clock ticking over does not
   * count, and not the server's rows replacing cached ones. Adjusted during
   * render, as React recommends for state that follows props.
   */
  const keys = useMemo(() => entries.map(keyExtractor).join('|'), [entries]);
  const [syncedKeys, setSyncedKeys] = useState<string | null>(null);
  const [animates, setAnimates] = useState(false);
  if (!animates && isSynced) {
    if (syncedKeys === null) setSyncedKeys(keys);
    else if (keys !== syncedKeys) setAnimates(true);
  }

  // Brought into view once its card is in the list, which may be after the rows load.
  const targetIndex = targetId
    ? entries.findIndex(entry => entry.type === 'card' && entry.bookmark.entityId === targetId)
    : -1;
  // Once the list has placed its cards: before that it has nowhere to scroll to.
  useEffect(() => {
    if (isListReady && targetIndex >= 0) {
      // Centred, so the floating bottom bar never covers it; the list's ends clamp the first and last.
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        animated: !reduceMotion,
        viewPosition: 0.5,
      });
    }
  }, [isListReady, reduceMotion, targetId, targetIndex]);

  const renderItem = useCallback(
    ({ item }: { item: ListEntry }): ReactElement =>
      item.type === 'section' ? (
        <SectionHeader entry={item} />
      ) : (
        <View className='px-3 pb-3'>
          <BookmarkCard
            bookmark={item.bookmark}
            view={view}
            currentUserId={currentUserId}
            onRemind={onRemind}
            isTarget={item.bookmark.entityId === targetId}
          />
        </View>
      ),
    [currentUserId, onRemind, targetId, view],
  );

  const empty = isLoading ? (
    <BookmarksSkeleton />
  ) : (
    // ListEmpty pads more above itself than below; pb-6 evens it out, so it sits centred.
    <View className='flex-1 justify-center pb-6'>
      <ListEmpty
        icon={loadFailed ? CloudOff : TABS[view].icon}
        title={loadFailed ? LOAD_FAILED.title : EMPTY[view].title}
        body={loadFailed ? LOAD_FAILED.body : EMPTY[view].body}
        illustration={BookmarksEmptyIllustration}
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
        estimatedItemSize={BOOKMARK_CARD_ESTIMATED_HEIGHT}
        // A page is the window's width and nearly its height: the cards draw on the first pass rather than after the list has measured itself.
        estimatedListSize={{ width, height }}
        {...(animates ? { itemLayoutAnimation: ITEM_LAYOUT } : {})}
        ListEmptyComponent={empty}
        showsVerticalScrollIndicator={false}
        extraData={targetId}
        {...(onTargetSeen ? { onScrollBeginDrag: onTargetSeen } : {})}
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
          <BookmarksSkeleton />
        </View>
      ) : null}
    </View>
  );
});

/**
 * One text, the detail nested in it, rather than a row of two: a text sized
 * to its own words in a row can be laid out a hair narrower than it measured
 * and wrap, which cut "This week" to "This". Its box is the height the list
 * was told, with the text on its bottom padding.
 */
function SectionHeader({ entry }: { entry: SectionEntry }): ReactElement {
  return (
    <View className='justify-end px-4 pb-2' style={{ height: entry.height }}>
      <Text
        accessibilityRole='header'
        numberOfLines={1}
        className={cn(
          'text-body-sm font-spaces-semibold',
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

/** One placeholder card each, with bars as wide as a place, a line and its end might be. */
const SKELETON_WIDTHS: readonly PlaceholderWidths[] = [
  ['w-1/3', 'w-5/6', 'w-1/2'],
  ['w-1/4', 'w-3/4', 'w-2/5'],
  ['w-2/5', 'w-11/12', 'w-2/3'],
  ['w-1/4', 'w-2/3', 'w-1/2'],
];

/** Cards in the real card's frame, under one shared pulse while the first page loads. */
function BookmarksSkeleton(): ReactElement {
  const pulseStyle = useSkeletonPulse();

  return (
    <Animated.View
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel='Loading bookmarks'
      className='pt-4'
      style={pulseStyle}
    >
      {SKELETON_WIDTHS.map((widths, index) => (
        <View key={index} className='px-3 pb-3'>
          <BookmarkCardPlaceholder widths={widths} />
        </View>
      ))}
    </Animated.View>
  );
}
