import { LegendList } from '@legendapp/list/react-native';
import { type ReactElement, useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaView } from '@/src/components/ui/safe-area-view';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useUniwind } from 'uniwind';

import { haptics } from '@/src/utils/haptics';
import { awaitsAnswer, settledRows } from '@/src/utils/localLists';
import { AppHeader } from '@/src/components/app-header';
import { HeaderBackButton } from '@/src/components/ui/header-icon-button';
import { Badge } from '@/src/components/ui/badge';
import {
  ListEmptyState,
  EMPTY_STATE_BOTTOM_INSET,
  type EmptyIllustrationName,
} from '@/src/components/ui/empty-state';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import {
  BookmarkListDivider,
  BookmarkListItem,
} from '@/src/features/bookmarks/components/bookmark-list-item';
import {
  BOOKMARK_TABS,
  partitionMessageBookmarks,
  type BookmarkTab,
} from '@/src/features/bookmarks/bookmark-utils';
import {
  MessageReminderOptionsSheet,
  type MessageActionsTarget,
} from '@/src/features/chat/v2/components/message-actions-sheet';
import { isCachedFallbackAnswer, useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { useStoredBookmarks } from '@/src/features/chat/v3/local/directory/lists';
import { useReportListOpen } from '@/src/observability/logging/hooks/lists/useReportListOpen';

const SHEET_TOP_RADIUS = 28;
const DEFAULT_BOOKMARK_TAB_LABEL = 'Bookmarks';
const BOOKMARK_EMPTY_STATE: Record<
  BookmarkTab,
  { title: string; description: string; illustration: EmptyIllustrationName }
> = {
  all: {
    title: 'No bookmarks yet',
    description: 'Saved messages and reminders will appear here.',
    illustration: 'bookmarks',
  },
  reminder: {
    title: 'No reminders yet',
    description: 'Message reminders will appear here.',
    illustration: 'bookmarkReminders',
  },
  complete: {
    title: 'No completed bookmarks',
    description: 'Bookmarks you mark complete will appear here.',
    illustration: 'bookmarkComplete',
  },
};

const BookmarksScreen = (): ReactElement => {
  const router = useRouter();
  const { theme } = useUniwind();
  const { userID, workspaceId } = useAuthContextValues();
  const [activeTab, setActiveTab] = useState<BookmarkTab>('all');
  const [reminderTarget, setReminderTarget] = useState<MessageActionsTarget | null>(null);
  const [isReminderSheetOpen, setIsReminderSheetOpen] = useState(false);
  const { messageId: targetMessageIdParam } = useLocalSearchParams<{ messageId?: string }>();
  const targetMessageId = Array.isArray(targetMessageIdParam)
    ? targetMessageIdParam[0]
    : targetMessageIdParam;
  const bookmarksQuery = queries.userBookmarks();
  const bookmarksResult = useQuery(bookmarksQuery);
  const [zeroBookmarks, details] = bookmarksResult;
  // Chat V3 (read once per mount): my bookmarks stored in SQLite (Zero's settled answer is written
  // there), shown at once and offline, with my pending bookmark changes laid over them; each row's
  // message preview is stored the same way.
  const isV3 = useChatV3OnMount();
  const localOwner = useMemo(
    () => (isV3 ? { userId: userID, workspaceId } : undefined),
    [isV3, userID, workspaceId],
  );
  const stored = useStoredBookmarks(isV3, { userId: userID, workspaceId }, bookmarksQuery, {
    rows: settledRows(
      zeroBookmarks,
      details.type === 'complete',
      isCachedFallbackAnswer(bookmarksResult),
    ),
    isLive: true,
  });
  const rawBookmarks = stored?.rows ?? zeroBookmarks;

  const { allBookmarks, reminderBookmarks, completedBookmarks, visibleBookmarks } = useMemo(() => {
    const partitioned = partitionMessageBookmarks(rawBookmarks ?? []);
    return {
      allBookmarks: partitioned.all,
      reminderBookmarks: partitioned.reminder,
      completedBookmarks: partitioned.complete,
      visibleBookmarks: partitioned[activeTab],
    };
  }, [activeTab, rawBookmarks]);
  useReportListOpen('bookmarks', stored?.source ?? 'zero', allBookmarks.length);
  const activeTabLabel =
    BOOKMARK_TABS.find(tab => tab.id === activeTab)?.label ?? DEFAULT_BOOKMARK_TAB_LABEL;
  const emptyState = BOOKMARK_EMPTY_STATE[activeTab];
  const tabCounts: Record<BookmarkTab, number> = {
    all: allBookmarks.length,
    reminder: reminderBookmarks.length,
    complete: completedBookmarks.length,
  };
  const handleRemind = useCallback((target: MessageActionsTarget): void => {
    setReminderTarget(target);
    setIsReminderSheetOpen(true);
  }, []);
  const handleReminderSheetOpenChange = useCallback((open: boolean): void => {
    setIsReminderSheetOpen(open);
    if (!open) setReminderTarget(null);
  }, []);
  const handleTabChange = useCallback(
    (tab: BookmarkTab): void => {
      if (tab !== activeTab) {
        void haptics.selection();
      }
      setActiveTab(tab);
    },
    [activeTab],
  );
  const handleBack = useCallback((): void => {
    router.back();
  }, [router]);

  return (
    <View className='flex-1 bg-tabs-screen'>
      <Stack.Screen options={{ headerShown: false }} />

      <SafeAreaView style={{ flex: 1 }} edges={['top']}>
        <AppHeader absolute={false} className='pb-2'>
          <View className='flex-1 flex-row items-center gap-3'>
            <HeaderBackButton liquidGlass accessibilityLabel='Go back' onPress={handleBack} />
            <AppHeader.Title className='text-foreground'>Bookmarks</AppHeader.Title>
          </View>
          <View className='flex-row items-center gap-4'>
            <AppHeader.XyneAI />
            <AppHeader.UserProfile />
          </View>
        </AppHeader>

        <View className='flex-1 pt-2'>
          <View
            className='flex-1 overflow-hidden bg-tabs-screen'
            style={{
              borderTopLeftRadius: SHEET_TOP_RADIUS,
              borderTopRightRadius: SHEET_TOP_RADIUS,
            }}
          >
            <View className='px-3 pb-2.5 pt-3'>
              <View className='flex-row gap-2'>
                {BOOKMARK_TABS.map(tab => (
                  <Badge
                    key={tab.id}
                    label={tab.label}
                    count={tabCounts[tab.id]}
                    variant={activeTab === tab.id ? 'active' : 'default'}
                    accessibilityRole='button'
                    accessibilityLabel={`${tab.label} bookmarks`}
                    accessibilityState={{ selected: activeTab === tab.id }}
                    onPress={() => handleTabChange(tab.id)}
                  />
                ))}
              </View>
            </View>

            {/* Chat V3: nothing stored and no answer yet (offline) is loading, not empty. */}
            {awaitsAnswer(isV3, rawBookmarks?.length ?? 0, details.type === 'complete') ? (
              <View className='flex-1 items-center justify-center'>
                <ActivityIndicator />
              </View>
            ) : visibleBookmarks.length === 0 ? (
              <ListEmptyState
                illustration={emptyState.illustration}
                title={emptyState.title}
                subtitle={emptyState.description}
                insetBottom={EMPTY_STATE_BOTTOM_INSET}
              />
            ) : (
              <LegendList
                data={visibleBookmarks}
                keyExtractor={item => item.id}
                renderItem={({ item }) => (
                  <BookmarkListItem
                    activeTab={activeTab}
                    bookmark={item}
                    currentUserId={userID}
                    isTarget={item.entityId === targetMessageId}
                    localOwner={localOwner}
                    onRemind={handleRemind}
                  />
                )}
                ItemSeparatorComponent={BookmarkListDivider}
                extraData={`${theme}:${activeTab}:${targetMessageId ?? ''}`}
                recycleItems
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ paddingBottom: 16, paddingTop: 4 }}
                accessibilityLabel={`${activeTabLabel} bookmark list`}
              />
            )}
          </View>
        </View>
      </SafeAreaView>
      <MessageReminderOptionsSheet
        target={reminderTarget}
        isOpen={isReminderSheetOpen}
        onOpenChange={handleReminderSheetOpenChange}
        currentUserId={userID}
      />
    </View>
  );
};

export default BookmarksScreen;
