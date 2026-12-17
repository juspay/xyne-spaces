import { observable, type Observable } from '@legendapp/state';
import { useObservable } from '@legendapp/state/react';
import { addDays } from 'date-fns';
import { useFocusEffect } from 'expo-router';
import { Clock, CloudOff, PencilLine, Send, Sparkle } from 'lucide-react-native';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';

import { clearDraft } from '@/src/components/input-composer/utils/drafts';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { reminderSetLabel } from '@/src/features/bookmarks/bookmark-utils';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import { messageTypeNameOf } from '@/src/features/chat/v3/data/toConversationInput';
import {
  CardListPage,
  LoadingCard,
  type CardSection,
} from '@/src/features/conversation/components/card-list';
import { ScheduleTray } from '@/src/features/conversation/components/trays/schedule-tray';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { scheduleDateLabel } from '@/src/features/conversation/model/schedule-time';
import { ScreenHeader, useScreenHeaderHeight } from '@/src/features/screen-header';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { FilterBar, type FilterBarOption } from '@/src/ui/filter-bar';
import type { GlyphProps } from '@/src/ui/icons';
import { Pager } from '@/src/ui/pager';
import { TOAST_DURATIONS, toast } from '@/src/ui/toast';
import { runQueuedMutation } from '@/src/utils/queued-mutation';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import {
  groupDrafts,
  groupScheduled,
  groupSent,
  type DraftItem,
  type DraftsGroup,
  type DraftsSentView,
  type ScheduledGroup,
} from '../drafts-sent-split';
import {
  canSendDraft,
  composerDraftLookupId,
  sortDrafts,
  sortScheduled,
  type DelayedMessageRow,
  type SentMessageRow,
} from '../drafts-sent-utils';
import { usePendingRemovals } from '../pending-removal';
import { filterDismissedTwinDrafts, useDismissedTwinDraftIds } from '../twin-draft-dismissed';
import { listTwinDraftViews } from '../twin-draft-utils';
import { useSentMessages } from '../use-sent-messages';
import {
  DraftCard,
  ScheduledCard,
  SentCard,
  TwinCard,
  type DraftsSentHandlers,
  type ScheduleTarget,
} from './drafts-sent-cards';
import { ScheduledMessageEditor } from './scheduled-message-editor';

/**
 * Which tab is open. Module-level, as Bookmarks' is: the chips and the pager
 * both need it without either owning the other, and coming back to the
 * screen finds the same tab.
 */
const draftsSentView$ = observable<DraftsSentView>('drafts');

/**
 * Opens on `view`. The route sets it from its `tab` param before this
 * screen mounts, so the pager starts there rather than sliding to it.
 */
export const setDraftsSentView = (view: DraftsSentView): void => draftsSentView$.set(view);

const VIEWS: readonly DraftsSentView[] = ['drafts', 'scheduled', 'sent'];

const TABS: Record<DraftsSentView, { label: string; icon: ComponentType<GlyphProps> }> = {
  drafts: { label: 'Drafts', icon: PencilLine },
  scheduled: { label: 'Scheduled', icon: Clock },
  sent: { label: 'Sent', icon: Send },
};

const DRAFT_GROUP_LABELS: Record<DraftsGroup, string> = {
  twin: 'Suggested by Twin',
  today: 'Today',
  thisWeek: 'This week',
  earlier: 'Earlier',
};

const SCHEDULED_GROUP_LABELS: Record<ScheduledGroup, string> = {
  pastDue: 'Past due',
  today: 'Today',
  tomorrow: 'Tomorrow',
  later: 'Later',
};

const EMPTY: Record<DraftsSentView, { title: string; body: string }> = {
  drafts: { title: 'No drafts', body: 'Messages you start and don’t send stay here.' },
  scheduled: {
    title: 'Nothing scheduled',
    body: 'Hold a draft and choose Schedule to send it later.',
  },
  sent: { title: 'Nothing sent yet', body: 'Messages you send show up here.' },
};

const NAMES: Record<DraftsSentView, string> = {
  drafts: 'drafts',
  scheduled: 'scheduled messages',
  sent: 'sent messages',
};

/** Nothing loaded and the sync failed: not "none yet", which only the server's answer can say. */
const loadFailed = (view: DraftsSentView): { title: string; body: string } => ({
  title: `Couldn’t load ${NAMES[view]}`,
  body: 'Check your connection. They show up here once Spaces reconnects.',
});

// A native view outside Uniwind's mapping takes this rather than `flex-1`.
const styles = StyleSheet.create({ fill: { flex: 1 } });

const itemKey = (item: { id: string }): string => item.id;
const sentKey = (message: SentMessageRow): string => message.messageId;

/** What the user wrote: not the system lines ("changed Tom's role") or bot events sent in their name. */
const isOwnWords = (message: SentMessageRow): boolean => {
  const type = messageTypeNameOf(message.msgType);
  return type !== 'SYSTEM' && type !== 'BOT';
};

/** "Scheduled for Tomorrow, 9:00 am", with Undo when it moved a scheduled message. */
const showScheduledToast = (scheduledFor: number, undo?: () => void): void => {
  toast.success(`Scheduled for ${reminderSetLabel(scheduledFor, Date.now())}`, {
    ...(undo ? { action: { label: 'Undo', onPress: undo } } : {}),
  });
};

/**
 * Drafts & Sent in the new design: Drafts (Twin's suggestions first, then the
 * user's own), Scheduled and Sent, each a list of the card lists' cards under
 * chips that stay put while the tabs swipe beneath them.
 */
export function DraftsSentScreen(): ReactElement {
  const { userID } = useAuthContextValues();
  const zero = useZero();
  const now = useNow();
  const headerHeight = useScreenHeaderHeight();
  const [rawDrafts, draftDetails] = useQuery(queries.userDrafts());
  const [rawScheduled, scheduledDetails] = useQuery(queries.userDelayedMessages());
  const sent = useSentMessages(true);
  const dismissedTwinIds = useDismissedTwinDraftIds();
  const { hidden, removals } = usePendingRemovals();
  const [scheduleTarget, setScheduleTarget] = useState<ScheduleTarget | null>(null);
  const [editing, setEditing] = useState<DelayedMessageRow | null>(null);
  const tabBarHeight = useSpacesTabBarHeight();

  /*
   * The scheduled message's editor belongs to Scheduled: moving to another
   * tab, leaving the screen, or Back closes it. Back closes only it.
   */
  const selectView = useCallback((view: DraftsSentView): void => {
    setDraftsSentView(view);
    if (view !== 'scheduled') setEditing(null);
  }, []);
  const stopEditing = useCallback((): void => setEditing(null), []);
  useFocusEffect(useCallback(() => stopEditing, [stopEditing]));
  const isEditing = editing !== null;
  useEffect(() => {
    if (!isEditing) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setEditing(null);
      return true;
    });
    return (): void => subscription.remove();
  }, [isEditing]);

  const isShown = useCallback((item: { id: string }): boolean => !hidden.has(item.id), [hidden]);
  const drafts = useMemo(() => sortDrafts(rawDrafts).filter(isShown), [isShown, rawDrafts]);
  const twins = useMemo(
    () =>
      filterDismissedTwinDrafts(listTwinDraftViews(rawDrafts), dismissedTwinIds).filter(isShown),
    [dismissedTwinIds, isShown, rawDrafts],
  );
  const scheduled = useMemo(
    () => sortScheduled(rawScheduled).filter(isShown),
    [isShown, rawScheduled],
  );

  const draftSections = useMemo(() => groupDrafts(twins, drafts, now), [drafts, now, twins]);
  const scheduledSections = useMemo(() => groupScheduled(scheduled, now), [now, scheduled]);
  const sentSections = useMemo(
    () => groupSent(sent.rows.filter(isOwnWords), now),
    [now, sent.rows],
  );

  const counts$ = useObservable(
    () => ({ drafts: drafts.length + twins.length, scheduled: scheduled.length, sent: 0 }),
    [drafts.length, scheduled.length, twins.length],
  );

  const handlers = useMemo<DraftsSentHandlers>(
    () => ({
      remove: (id, copy, commit): void => {
        removals.hide(id, () => {
          void commit().then(done => {
            if (done) return;
            removals.restore(id);
            toast.error(copy.failed, { description: 'Please try again.' });
          });
        });
        // Undo runs before the toast's dismissal, which then finds nothing left to commit.
        toast.success(copy.done, {
          action: { label: 'Undo', onPress: () => removals.restore(id) },
          onDismiss: () => removals.commit(id),
        });
      },
      schedule: setScheduleTarget,
      edit: setEditing,
    }),
    [removals],
  );

  /*
   * As the classic screen schedules and reschedules: a failure throws, which
   * the tray shows. Scheduling a draft has no Undo: `create` deletes the draft
   * row, and there is no mutator to bring it back.
   */
  const confirmSchedule = useCallback(
    async (scheduledFor: number): Promise<void> => {
      if (!scheduleTarget) throw new Error('Nothing to schedule.');
      if (scheduleTarget.kind === 'draft') {
        const { draft } = scheduleTarget;
        if (!canSendDraft(draft.content, !!(draft.hasAttachment || draft.attachments?.length))) {
          throw new Error('Add a message or an attachment first.');
        }
        const created = await zero.mutate(
          mutators.delayedMessages.create({
            id: draft.id,
            channelId: draft.channelId,
            ...(draft.conversationId ? { conversationId: draft.conversationId } : {}),
            content: draft.content,
            scheduledFor,
            timestamp: Date.now(),
          }),
        ).client;
        if (created.type === 'error') throw new Error(created.error.message);
        clearDraft(composerDraftLookupId(draft.channelId, draft.conversationId));
        showScheduledToast(scheduledFor);
        return;
      }
      const { row } = scheduleTarget;
      const moved = await zero.mutate(
        mutators.delayedMessages.reschedule({ id: row.id, scheduledFor, timestamp: Date.now() }),
      ).client;
      if (moved.type === 'error') throw new Error(moved.error.message);
      // Undo puts it back only while its old time is still ahead once the toast has gone.
      if (row.scheduledFor - Date.now() <= TOAST_DURATIONS.prolonged) {
        showScheduledToast(scheduledFor);
        return;
      }
      showScheduledToast(scheduledFor, () => {
        void runQueuedMutation('delayedMessages.reschedule', () =>
          zero.mutate(
            mutators.delayedMessages.reschedule({
              id: row.id,
              scheduledFor: row.scheduledFor,
              timestamp: Date.now(),
            }),
          ),
        ).then(undone => {
          if (!undone) toast.error('Could not undo', { description: 'Please try again.' });
        });
      });
    },
    [scheduleTarget, zero],
  );

  const renderPage = useCallback(
    (view: DraftsSentView): ReactElement => {
      if (view === 'drafts') {
        return (
          <DraftsPage
            items={draftSections}
            isLoading={draftDetails.type === 'unknown' && rawDrafts.length === 0}
            isSynced={draftDetails.type === 'complete'}
            loadFailed={draftDetails.type === 'error' && rawDrafts.length === 0}
            currentUserId={userID}
            handlers={handlers}
          />
        );
      }
      if (view === 'scheduled') {
        return (
          <ScheduledPage
            items={scheduledSections}
            now={now}
            isLoading={scheduledDetails.type === 'unknown' && rawScheduled.length === 0}
            isSynced={scheduledDetails.type === 'complete'}
            loadFailed={scheduledDetails.type === 'error' && rawScheduled.length === 0}
            currentUserId={userID}
            handlers={handlers}
          />
        );
      }
      return (
        <SentPage
          sections={sentSections}
          isLoading={sent.isLoading && !sent.loadFailed}
          loadFailed={sent.loadFailed}
          loadsMore={
            sent.isLoadingMore || (sent.hasMore && sent.rows.length > 0 && !sent.loadFailed)
          }
          onEndReached={sent.loadMore}
          currentUserId={userID}
          handlers={handlers}
        />
      );
    },
    [
      draftDetails.type,
      draftSections,
      handlers,
      now,
      rawDrafts.length,
      rawScheduled.length,
      scheduledDetails.type,
      scheduledSections,
      sent.hasMore,
      sent.isLoading,
      sent.isLoadingMore,
      sent.loadFailed,
      sent.loadMore,
      sent.rows.length,
      sentSections,
      userID,
    ],
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The pages are what the header and the bottom bar blur; the header floats over them. */}
      <BlurTarget style={styles.fill}>
        <View className='flex-1' style={{ paddingTop: headerHeight }}>
          <DraftsSentTabs counts$={counts$} hasTwin={twins.length > 0} onSelect={selectView} />
          <Pager
            ids={VIEWS}
            active$={draftsSentView$}
            onSelect={selectView}
            renderPage={renderPage}
          />
        </View>
      </BlurTarget>
      <ScreenHeader title='Drafts & Sent' searchTab='messages' />
      <ScheduledMessageEditor
        row={editing ? (scheduled.find(row => row.id === editing.id) ?? editing) : null}
        onClose={stopEditing}
        onReschedule={row => setScheduleTarget({ kind: 'scheduled', row })}
        bottomOffset={tabBarHeight}
      />
      {/* After the editor, so the tray opened from its pill comes up over it. */}
      <ScheduleTray
        isOpen={scheduleTarget !== null}
        mode={scheduleTarget?.kind === 'scheduled' ? 'reschedule' : 'create'}
        onOpenChange={open => {
          if (!open) setScheduleTarget(null);
        }}
        onConfirm={confirmSchedule}
      />
    </View>
  );
}

/** The chips; Drafts and Scheduled count theirs, and Drafts has a dot while Twin waits. */
function DraftsSentTabs({
  counts$,
  hasTwin,
  onSelect,
}: {
  counts$: Observable<Record<DraftsSentView, number>>;
  hasTwin: boolean;
  onSelect: (view: DraftsSentView) => void;
}): ReactElement {
  const options = useMemo<readonly FilterBarOption<DraftsSentView>[]>(
    () =>
      VIEWS.map(id => ({
        id,
        label: TABS[id].label,
        icon: TABS[id].icon,
        // Sent is paginated: its total is not known.
        showsCount: id !== 'sent',
        alert: id === 'drafts' && hasTwin ? 'Twin suggestions' : undefined,
      })),
    [hasTwin],
  );

  // A View, not a fragment: FilterBar's ScrollView grows by default and would share the pager's height.
  return (
    <View>
      <FilterBar
        filters={options}
        active$={draftsSentView$}
        counts$={counts$}
        onSelect={onSelect}
      />
    </View>
  );
}

type PageProps = {
  isLoading: boolean;
  isSynced: boolean;
  loadFailed: boolean;
  currentUserId: string;
  handlers: DraftsSentHandlers;
};

const emptyOf = (
  view: DraftsSentView,
  failed: boolean,
): { icon: ComponentType<GlyphProps>; title: string; body: string } =>
  failed ? { icon: CloudOff, ...loadFailed(view) } : { icon: TABS[view].icon, ...EMPTY[view] };

/** Drafts: Twin's suggestions under their sparkle, then the user's own by when they were edited. */
const DraftsPage = memo(function DraftsPage({
  items,
  isLoading,
  isSynced,
  loadFailed: failed,
  currentUserId,
  handlers,
}: PageProps & { items: ReturnType<typeof groupDrafts> }): ReactElement {
  const sections = useMemo(
    () =>
      items.map((section): CardSection<DraftItem> => ({
        key: section.group,
        label: DRAFT_GROUP_LABELS[section.group],
        detail: section.group === 'twin' ? String(section.items.length) : '',
        tone: section.group === 'twin' ? 'strong' : 'muted',
        ...(section.group === 'twin' ? { icon: Sparkle } : {}),
        items: section.items,
      })),
    [items],
  );
  const renderCard = useCallback(
    (item: DraftItem): ReactElement =>
      item.kind === 'twin' ? (
        <TwinCard item={item.twin} currentUserId={currentUserId} handlers={handlers} />
      ) : (
        <DraftCard item={item.draft} currentUserId={currentUserId} handlers={handlers} />
      ),
    [currentUserId, handlers],
  );

  return (
    <CardListPage
      sections={sections}
      keyOf={itemKey}
      renderCard={renderCard}
      isLoading={isLoading}
      isSynced={isSynced}
      empty={emptyOf('drafts', failed)}
      loadingLabel='Loading drafts'
    />
  );
});

/** Beside Past due, how many; beside Today and Tomorrow, their dates. */
const scheduledDetail = (group: ScheduledGroup, count: number, now: number): string => {
  if (group === 'pastDue') return String(count);
  if (group === 'today') return scheduleDateLabel(new Date(now));
  if (group === 'tomorrow') return scheduleDateLabel(addDays(now, 1));
  return '';
};

/** Scheduled: past due first, warning as Bookmarks' overdue do, then by the day each sends. */
const ScheduledPage = memo(function ScheduledPage({
  items,
  now,
  isLoading,
  isSynced,
  loadFailed: failed,
  currentUserId,
  handlers,
}: PageProps & { items: ReturnType<typeof groupScheduled>; now: number }): ReactElement {
  const sections = useMemo(
    () =>
      items.map((section): CardSection<DelayedMessageRow> => ({
        key: section.group,
        label: SCHEDULED_GROUP_LABELS[section.group],
        detail: scheduledDetail(section.group, section.items.length, now),
        tone: section.group === 'pastDue' ? 'warning' : 'strong',
        items: section.items,
      })),
    [items, now],
  );
  const renderCard = useCallback(
    (row: DelayedMessageRow): ReactElement => (
      <ScheduledCard item={row} currentUserId={currentUserId} handlers={handlers} />
    ),
    [currentUserId, handlers],
  );

  return (
    <CardListPage
      sections={sections}
      keyOf={itemKey}
      renderCard={renderCard}
      isLoading={isLoading}
      isSynced={isSynced}
      empty={emptyOf('scheduled', failed)}
      loadingLabel='Loading scheduled messages'
    />
  );
});

/** Sent: by the day each went, a page at a time, the next on its way as one placeholder card. */
const SentPage = memo(function SentPage({
  sections: days,
  isLoading,
  loadFailed: failed,
  loadsMore,
  onEndReached,
  currentUserId,
  handlers,
}: Omit<PageProps, 'isSynced'> & {
  sections: ReturnType<typeof groupSent>;
  /** The next page is on its way, or will be once scrolled to. */
  loadsMore: boolean;
  onEndReached: () => Promise<void>;
}): ReactElement {
  const sections = useMemo(
    () =>
      days.map((day): CardSection<SentMessageRow> => ({
        key: day.key,
        label: day.label,
        detail: '',
        tone: 'muted',
        items: day.items,
      })),
    [days],
  );
  const renderCard = useCallback(
    (message: SentMessageRow): ReactElement => (
      <SentCard item={message} currentUserId={currentUserId} handlers={handlers} />
    ),
    [currentUserId, handlers],
  );
  const loadMore = useCallback((): void => void onEndReached(), [onEndReached]);

  return (
    <CardListPage
      sections={sections}
      keyOf={sentKey}
      renderCard={renderCard}
      isLoading={isLoading}
      isSynced={!isLoading}
      empty={emptyOf('sent', failed)}
      loadingLabel='Loading sent messages'
      footer={
        loadsMore ? (
          <View className='px-3 pb-3'>
            <LoadingCard label='Loading more sent messages' />
          </View>
        ) : null
      }
      onEndReached={loadMore}
    />
  );
});
