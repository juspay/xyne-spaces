import { observable, type Observable } from '@legendapp/state';
import { useObservable, useObserveEffect } from '@legendapp/state/react';
import type { Bookmark as BookmarkRow } from '@xyne/shared';
import { addDays } from 'date-fns';
import { router, useLocalSearchParams } from 'expo-router';
import { Bookmark, Check, Clock } from 'lucide-react-native';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { StyleSheet, View } from 'react-native';

import type { EmptyIllustrationName } from '@/src/components/ui/empty-state';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import type { MessageActionsTarget } from '@/src/features/chat/v2/components/message-actions-sheet';
import {
  CardListPage,
  type CardSection,
  type CardSectionTone,
} from '@/src/features/conversation/components/card-list';
import { ReminderTray } from '@/src/features/conversation/components/trays/reminder-tray';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { scheduleDateLabel } from '@/src/features/conversation/model/schedule-time';
import { ScreenHeader, useScreenHeaderHeight } from '@/src/features/screen-header';
import { useQuery } from '@/src/hooks/useQuery';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { FilterBar, type FilterBarOption } from '@/src/ui/filter-bar';
import type { GlyphProps } from '@/src/ui/icons';
import { Pager } from '@/src/ui/pager';
import { queries } from '@/src/zero/queries';

import {
  countBookmarks,
  splitBookmarks,
  type BookmarkGroup,
  type BookmarkSection,
  type BookmarkView,
} from '../bookmark-utils';
import { useBookmarkMutations } from '../hooks/use-bookmark-mutations';
import { BookmarkCard, showReminderSetToast, type OpenReminderTray } from './bookmark-card';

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

const EMPTY: Record<
  BookmarkView,
  { illustration: EmptyIllustrationName; title: string; body: string }
> = {
  saved: {
    illustration: 'bookmarksSaved',
    title: 'No bookmarks yet',
    body: 'Long press a message and tap Add bookmark.',
  },
  reminders: {
    illustration: 'bookmarksReminders',
    title: 'No reminders',
    body: 'Long press a message and tap Remind me.',
  },
  completed: {
    illustration: 'bookmarksDone',
    title: 'Nothing done yet',
    body: 'Reminders you mark as done show up here.',
  },
};

/** Nothing loaded and the sync failed: not "none yet", which only the server's answer can say. */
const LOAD_FAILED = {
  illustration: 'loadFailed',
  title: "Couldn't load bookmarks",
  body: 'Check your connection. They show up here once Spaces reconnects.',
} as const;

// A native view outside Uniwind's mapping takes this rather than `flex-1`.
const styles = StyleSheet.create({ fill: { flex: 1 } });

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

/** Beside a header: how many are overdue, or the day Today and Tomorrow's reminders fall on. */
const sectionDetail = (view: BookmarkView, section: BookmarkSection, now: number): string => {
  if (section.group === 'overdue') return String(section.bookmarks.length);
  if (view !== 'reminders') return '';
  if (section.group === 'today') return scheduleDateLabel(new Date(now));
  if (section.group === 'tomorrow') return scheduleDateLabel(addDays(now, 1));
  return '';
};

/** Overdue warns; reminders' days read strong; Saved and Completed's dates sit back. */
const sectionTone = (view: BookmarkView, group: BookmarkGroup): CardSectionTone => {
  if (group === 'overdue') return 'warning';
  return view === 'reminders' ? 'strong' : 'muted';
};

const keyOf = (bookmark: BookmarkRow): string => bookmark.id;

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
  const cardSections = useMemo(
    () =>
      sections.map((section): CardSection<BookmarkRow> => ({
        key: section.group,
        label: GROUP_LABELS[section.group],
        detail: sectionDetail(view, section, now),
        tone: sectionTone(view, section.group),
        items: section.bookmarks,
      })),
    [now, sections, view],
  );

  const renderCard = useCallback(
    (bookmark: BookmarkRow): ReactElement => (
      <BookmarkCard
        bookmark={bookmark}
        view={view}
        currentUserId={currentUserId}
        onRemind={onRemind}
        isTarget={bookmark.entityId === targetId}
      />
    ),
    [currentUserId, onRemind, targetId, view],
  );

  const target = targetId
    ? sections.flatMap(section => section.bookmarks).find(row => row.entityId === targetId)
    : undefined;

  return (
    <CardListPage
      sections={cardSections}
      keyOf={keyOf}
      renderCard={renderCard}
      isLoading={isLoading}
      isSynced={isSynced}
      empty={loadFailed ? LOAD_FAILED : EMPTY[view]}
      loadingLabel='Loading bookmarks'
      targetKey={target?.id}
      {...(onTargetSeen ? { onScrollBeginDrag: onTargetSeen } : {})}
      extraData={targetId}
    />
  );
});
