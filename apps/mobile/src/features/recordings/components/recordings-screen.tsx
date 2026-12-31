import { observable, type Observable } from '@legendapp/state';
import { useObservable } from '@legendapp/state/react';
import { Lock, MessagesSquare, Mic, Pause, Play } from 'lucide-react-native';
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
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import type { EmptyIllustrationName } from '@/src/components/ui/empty-state';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import { CardListPage, type CardSection } from '@/src/features/conversation/components/card-list';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { groupByDay, type DaySection } from '@/src/features/conversation/model/day-sections';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { FAB_GAP } from '@/src/features/quick-actions/constants';
import { ScreenHeader, useScreenHeaderHeight } from '@/src/features/screen-header';
import { useQuery } from '@/src/hooks/useQuery';
import { useRecordingStore } from '@/src/hooks/useRecordingStore';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { FilterBar, type FilterBarOption } from '@/src/ui/filter-bar';
import type { GlyphProps } from '@/src/ui/icons';
import { Pager } from '@/src/ui/pager';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';
import {
  formatElapsedTime,
  generateRecordingTitle,
  logRecordingError,
} from '@/src/utils/recordingUtils';
import { queries } from '@/src/zero/queries';

import {
  RECORDINGS_LIMIT,
  recordingsIn,
  threadOfRow,
  type RecordingRow,
  type RecordingThread,
  type RecordingsView,
} from '../recordings-utils';
import {
  startRecordingGuarded,
  useElapsedMs,
  useRecordingSession,
  type RecordingSession,
} from '../use-recording-session';
import { NameTray, useRecordingActions } from './recording-actions';
import {
  LiveDot,
  LiveRecordingCard,
  RecordingCard,
  Waveform,
  recordingTitleOf,
  useRecordingPlace,
  type RecordingCardActions,
} from './recording-cards';

/** Which tab is open; module-level, as the other card lists' are, so coming back finds it. */
const recordingsView$ = observable<RecordingsView>('all');

const VIEWS: readonly RecordingsView[] = ['all', 'personal', 'threads'];

const TABS: Record<RecordingsView, { label: string; icon: ComponentType<GlyphProps> }> = {
  all: { label: 'All', icon: Mic },
  personal: { label: 'Personal', icon: Lock },
  threads: { label: 'In threads', icon: MessagesSquare },
};

const EMPTY: Record<
  RecordingsView,
  { illustration: EmptyIllustrationName; title: string; body: string }
> = {
  all: {
    illustration: 'recordingsAll',
    title: 'No recordings yet',
    body: 'Tap Record to capture a conversation. You get a transcript and a summary.',
  },
  personal: {
    illustration: 'recordingsPersonal',
    title: 'No personal recordings',
    body: 'Recordings you start here stay private until you share them.',
  },
  threads: {
    illustration: 'recordingsThreads',
    title: 'No recordings in threads',
    body: 'In a thread, choose Take notes from the menu to record it there.',
  },
};

const LOAD_FAILED = {
  illustration: 'loadFailed',
  title: 'Couldn’t load recordings',
  body: 'Check your connection. They show up here once Spaces reconnects.',
} as const;

const styles = StyleSheet.create({ fill: { flex: 1 } });

type ListItem = { kind: 'live' } | { kind: 'row'; row: RecordingRow };

const LIVE_ITEM: ListItem = { kind: 'live' };

const itemKey = (item: ListItem): string => (item.kind === 'live' ? 'live' : item.row.id);

/**
 * Recordings in the new design: the user's recordings by day under All,
 * Personal and In threads, the one in progress on top, and Record above the
 * bottom bar, which grows into the live controls while it records.
 */
export function RecordingsScreen(): ReactElement {
  const { userID } = useAuthContextValues();
  const now = useNow();
  const headerHeight = useScreenHeaderHeight();
  const tabBarHeight = useSpacesTabBarHeight();
  const [rows, details] = useQuery(
    queries.userRecordings({ limit: RECORDINGS_LIMIT, start: null }),
  );
  const session = useRecordingSession();
  const { status, externalId, startedIn } = session;
  const live = status === 'starting' || status === 'recording';
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set());
  const markStartedHere = useStartFailureToast();

  const { rename, share, remove, surfaces } = useRecordingActions({
    onDeleted: id => setDeleted(previous => new Set(previous).add(id)),
  });
  const actions = useMemo(() => ({ rename, share, remove }), [remove, rename, share]);

  // The recording in progress is the live card, not one of the day's.
  const saved = useMemo(
    () =>
      rows.filter(row => !deleted.has(row.externalId) && !(live && row.externalId === externalId)),
    [deleted, externalId, live, rows],
  );
  const liveRow = live ? rows.find(row => row.externalId === externalId) : undefined;
  // The store knows the thread from the tap; the synced row only once the server has it.
  const rowThread = useMemo(() => (liveRow ? threadOfRow(liveRow) : null), [liveRow]);
  const liveThread = live ? (startedIn ?? rowThread) : null;
  const liveView: RecordingsView | null = !live ? null : liveThread ? 'threads' : 'personal';

  const byView = useMemo(
    (): Record<RecordingsView, RecordingRow[]> => ({
      all: saved,
      personal: recordingsIn(saved, 'personal'),
      threads: recordingsIn(saved, 'threads'),
    }),
    [saved],
  );

  const counts$ = useObservable(
    () => ({
      all: byView.all.length,
      personal: byView.personal.length,
      threads: byView.threads.length,
    }),
    [byView],
  );

  const days = useMemo(
    () => ({
      all: groupByDay(byView.all, row => row.startedAt, now),
      personal: groupByDay(byView.personal, row => row.startedAt, now),
      threads: groupByDay(byView.threads, row => row.startedAt, now),
    }),
    [byView, now],
  );

  const requesting = useRef(false);
  const startRecording = useCallback(async (): Promise<void> => {
    if (requesting.current) return;
    requesting.current = true;
    try {
      void haptics.buttonTap();
      if (recordingsView$.peek() === 'threads') recordingsView$.set('all');
      const blocked = await startRecordingGuarded();
      if (blocked === null) markStartedHere();
      else if (blocked === 'mic-denied') {
        toast.error('Microphone access needed', {
          description: 'Allow microphone access in Settings to record.',
        });
      } else if (blocked === 'busy') {
        toast.error('Recording unavailable', {
          description: 'Finish your call or recording first.',
        });
      }
    } catch (error) {
      logRecordingError('RecordingsScreen.start', error);
      toast.error('Couldn’t start recording', { description: 'Please try again.' });
    } finally {
      requesting.current = false;
    }
  }, [markStartedHere]);

  const liveTitle = liveRow?.title?.trim()
    ? recordingTitleOf(liveRow.title)
    : generateRecordingTitle(session.startTime);
  const liveState =
    status === 'starting' ? 'starting' : session.isMicMuted ? 'paused' : 'recording';
  const liveCard = useMemo(
    () =>
      live ? (
        <LiveCard
          state={liveState}
          thread={liveThread}
          startTime={session.startTime}
          title={liveTitle}
          currentUserId={userID}
        />
      ) : null,
    [live, liveState, liveThread, liveTitle, session.startTime, userID],
  );

  const renderPage = useCallback(
    (view: RecordingsView): ReactElement => (
      <RecordingsPage
        view={view}
        days={days[view]}
        liveCard={liveView !== null && (view === 'all' || view === liveView) ? liveCard : null}
        now={now}
        isLoading={details.type === 'unknown' && rows.length === 0}
        isSynced={details.type === 'complete'}
        loadFailed={details.type === 'error' && rows.length === 0}
        currentUserId={userID}
        actions={actions}
      />
    ),
    [actions, days, details.type, liveCard, liveView, now, rows.length, userID],
  );

  const stopped = session.stopped;
  const defaultTitle = generateRecordingTitle(stopped?.startTime ?? null);

  return (
    <View className='flex-1 bg-spaces-background'>
      <BlurTarget style={styles.fill}>
        <View className='flex-1' style={{ paddingTop: headerHeight }}>
          <RecordingsTabs counts$={counts$} />
          <Pager
            ids={VIEWS}
            active$={recordingsView$}
            onSelect={view => recordingsView$.set(view)}
            renderPage={renderPage}
          />
        </View>
      </BlurTarget>
      <ScreenHeader title='Recordings' searchTab='calls' />
      <View
        pointerEvents='box-none'
        className='absolute inset-x-0'
        style={{ bottom: tabBarHeight + FAB_GAP }}
      >
        {live ? (
          <LiveBar session={session} />
        ) : (
          <RecordPill onPress={() => void startRecording()} />
        )}
      </View>
      {surfaces}
      {stopped ? (
        <NameTray
          title='Name your recording'
          initialValue=''
          placeholder={defaultTitle}
          hint={`Leave it empty to keep “${defaultTitle}”. The summary is written next.`}
          quietLabel='Use default'
          onSave={name => saveStoppedName(session, name.trim() || defaultTitle)}
          onQuiet={() => saveStoppedName(session, defaultTitle)}
          onClosed={session.closeNaming}
        />
      ) : null}
    </View>
  );
}

/**
 * Says so when a recording started on this screen fails to start: the store
 * moves from starting to error, with the server's reason logged, not shown.
 * Starts made elsewhere (a thread's Take notes, the widget) report their own
 * failures, so only the start this returns a marker for is reported here.
 */
function useStartFailureToast(): () => void {
  const status = useRecordingStore(s => s.status);
  const previous = useRef(status);
  const startedHere = useRef(false);
  useEffect(() => {
    if (previous.current === 'starting' && status !== 'starting') {
      if (status === 'error' && startedHere.current) {
        toast.error('Couldn’t start recording', {
          description: 'Check your connection and try again.',
        });
      }
      startedHere.current = false;
    }
    previous.current = status;
  }, [status]);
  return useCallback((): void => {
    startedHere.current = true;
  }, []);
}

/** Names the stopped recording; a refusal is shown and rethrown, so the tray stays up. */
const saveStoppedName = async (session: RecordingSession, title: string): Promise<void> => {
  try {
    await session.saveName(title);
    toast.success('Recording saved');
  } catch (error) {
    logRecordingError('RecordingsScreen.saveStoppedName', error);
    toast.error('Couldn’t save the name', { description: 'Please try again.' });
    throw error;
  }
};

function RecordingsTabs({
  counts$,
}: {
  counts$: Observable<Record<RecordingsView, number>>;
}): ReactElement {
  const options = useMemo<readonly FilterBarOption<RecordingsView>[]>(
    () => VIEWS.map(id => ({ id, label: TABS[id].label, icon: TABS[id].icon, showsCount: true })),
    [],
  );
  // A View, not a fragment: FilterBar's ScrollView grows by default and would share the pager's height.
  return (
    <View>
      <FilterBar
        filters={options}
        active$={recordingsView$}
        counts$={counts$}
        onSelect={view => recordingsView$.set(view)}
      />
    </View>
  );
}

const RecordingsPage = memo(function RecordingsPage({
  view,
  days,
  liveCard,
  now,
  isLoading,
  isSynced,
  loadFailed,
  currentUserId,
  actions,
}: {
  view: RecordingsView;
  days: DaySection<RecordingRow>[];
  /** The recording in progress, when it belongs on this tab. */
  liveCard: ReactElement | null;
  now: number;
  isLoading: boolean;
  isSynced: boolean;
  loadFailed: boolean;
  currentUserId: string;
  actions: RecordingCardActions;
}): ReactElement {
  const hasLive = liveCard !== null;
  const sections = useMemo(
    () => [
      ...(hasLive
        ? [{ key: 'now', label: 'Now', detail: '', tone: 'strong' as const, items: [LIVE_ITEM] }]
        : []),
      ...days.map((day): CardSection<ListItem> => ({
        key: day.key,
        label: day.label,
        detail: '',
        tone: 'muted',
        items: day.items.map((row): ListItem => ({ kind: 'row', row })),
      })),
    ],
    [days, hasLive],
  );
  const renderCard = useCallback(
    (item: ListItem): ReactElement =>
      item.kind === 'live' ? (
        (liveCard ?? <View />)
      ) : (
        <RecordingCard row={item.row} now={now} currentUserId={currentUserId} actions={actions} />
      ),
    [actions, currentUserId, liveCard, now],
  );

  return (
    <CardListPage
      sections={sections}
      keyOf={itemKey}
      renderCard={renderCard}
      isLoading={isLoading}
      isSynced={isSynced}
      empty={loadFailed ? LOAD_FAILED : EMPTY[view]}
      loadingLabel='Loading recordings'
      // Room under the last card for Record, or the live controls.
      footer={<View className='h-16' />}
      extraData={liveCard}
    />
  );
});

function LiveCard({
  thread,
  currentUserId,
  ...card
}: {
  state: 'starting' | 'recording' | 'paused';
  thread: RecordingThread | null;
  startTime: number | null;
  title: string;
  currentUserId: string;
}): ReactElement {
  const place = useRecordingPlace(thread, currentUserId);
  return <LiveRecordingCard {...card} place={place.label} />;
}

function RecordPill({ onPress }: { onPress: () => void }): ReactElement {
  const onAccent = colorOf(useCSSVariable(cssVar('accent-foreground')));
  return (
    <Animated.View entering={FadeIn} exiting={FadeOut} className='mr-4 self-end'>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Start recording'
        onPress={onPress}
        className='h-13 flex-row items-center gap-2 rounded-full bg-spaces-accent pl-4 pr-5 shadow-spaces-overlay active:opacity-pressed'
      >
        <Mic size={ICON_SIZE.md} color={onAccent} />
        <Text className='text-body font-spaces-semibold text-spaces-accent-foreground'>Record</Text>
      </Pressable>
    </Animated.View>
  );
}

/** The recording's controls in place of Record: how long, the mic's waves, pause and stop. */
function LiveBar({ session }: { session: RecordingSession }): ReactElement {
  const foreground = colorOf(useCSSVariable(cssVar('foreground')));
  const onAccent = colorOf(useCSSVariable(cssVar('accent-foreground')));
  const elapsed = useElapsedMs(session.startTime);
  const paused = session.isMicMuted;
  const canControl = session.status === 'recording';
  const listening = canControl && !paused;
  const state = !canControl ? 'Starting' : paused ? 'Paused' : 'Recording';
  const clock = formatElapsedTime(elapsed);
  const PauseIcon = paused ? Play : Pause;

  return (
    <Animated.View
      entering={FadeIn}
      exiting={FadeOut}
      accessibilityLabel={`${state}, ${clock}`}
      className='mx-4 h-16 flex-row items-center gap-3 rounded-full bg-spaces-overlay pl-5 pr-2 shadow-spaces-overlay'
    >
      <LiveDot active={listening} size='md' />
      <View>
        <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{state}</Text>
        <Text className='text-h2 font-spaces-semibold tabular-nums text-spaces-foreground'>
          {clock}
        </Text>
      </View>
      <View className='flex-1 items-center'>
        <Waveform bars={9} active={listening} height={ICON_SIZE.lg} />
      </View>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={paused ? 'Resume recording' : 'Pause recording'}
        disabled={!canControl}
        onPress={() => {
          void haptics.buttonTap();
          session.togglePause();
        }}
        className='size-12 items-center justify-center rounded-full bg-spaces-fill active:opacity-pressed disabled:opacity-disabled'
      >
        <PauseIcon size={ICON_SIZE.md} color={foreground} fill={foreground} />
      </Pressable>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Stop recording'
        disabled={!canControl}
        onPress={() => {
          void haptics.buttonTap();
          session.stop();
        }}
        className='size-12 items-center justify-center rounded-full bg-spaces-accent active:opacity-pressed disabled:opacity-disabled'
      >
        <View className='size-4 rounded-sm' style={{ backgroundColor: onAccent }} />
      </Pressable>
    </Animated.View>
  );
}
