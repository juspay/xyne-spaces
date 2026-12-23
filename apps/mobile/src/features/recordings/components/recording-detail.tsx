import { useObservable, useValue } from '@legendapp/state/react';
import { useNavigation, useRouter } from 'expo-router';
import {
  ChevronLeft,
  CloudOff,
  EllipsisVertical,
  FileText,
  Maximize,
  Mic,
  MonitorPlay,
  Pause,
  Pencil,
  Play,
  Share,
  Sparkle,
  Trash2,
  TriangleAlert,
} from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import {
  WithRecordingPlayback,
  nextPlaybackRate,
  useScrubTrack,
  type RecordingPlayback,
} from '@/src/components/recordings/RecordingPlayer';
import { ICON_SIZE, cssVar } from '@/src/design-system';
import { MarkdownSummary } from '@/src/features/call-detail/components/markdown-summary';
import { PlaceStrip } from '@/src/features/conversation/components/card-list';
import { MessageCardFrame } from '@/src/features/conversation/components/cards/message-card-frame';
import {
  TICKET_CARD_RADIUS,
  TICKET_STUB_RADIUS,
} from '@/src/features/conversation/constants/message-rows';
import { useNow } from '@/src/features/conversation/hooks/use-now';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { channelScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { getChannelById } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { recordingService } from '@/src/services/recordingService';
import type { RecordingDetail as RecordingDetailData } from '@/src/types/recordings';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { DropdownMenu, useRunAfterClose } from '@/src/ui/dropdown-menu';
import { FilterBar, type FilterBarOption } from '@/src/ui/filter-bar';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import { formatElapsedTime, logRecordingError } from '@/src/utils/recordingUtils';
import { queries } from '@/src/zero/queries';

import {
  RECORDINGS_LIMIT,
  durationOf,
  lineAt,
  speakerCount,
  spokenLinesOf,
  summaryStateOf,
  threadOfRow,
  type RecordingThread,
  type SpokenLine,
  type SummaryState,
} from '../recordings-utils';
import { useRecordingActions, type RecordingTarget } from './recording-actions';
import {
  SpeakerFace,
  recordingMetaOf,
  recordingTitleOf,
  useRecordingPlace,
} from './recording-cards';

type DetailTab = 'summary' | 'transcript';

const DETAIL_TABS: readonly FilterBarOption<DetailTab>[] = [
  { id: 'summary', label: 'Summary', icon: Sparkle, showsCount: false },
  { id: 'transcript', label: 'Transcript', icon: FileText, showsCount: false },
];

const noSeek = (): void => undefined;

const styles = StyleSheet.create({ fill: { flex: 1 } });

type Media = { state: 'loading' | 'failed' } | { state: 'ready'; uri: string };

type Load =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; recording: RecordingDetailData };

/**
 * A recording in the new design: its title and when, the thread it was taken
 * in, the player, and the summary or the transcript by speaker, which follows
 * playback and plays from a line when tapped.
 */
export function RecordingDetail({ recordingId }: { recordingId: string }): ReactElement {
  const router = useRouter();
  const now = useNow();
  const { userID } = useAuthContextValues();
  const background = colorOf(useCSSVariable(cssVar('background')));
  const glass = useGlassColors();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll, setRevealOffset } = useGlassHeaderReveal();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [media, setMedia] = useState<Media>({ state: 'loading' });
  const tab$ = useObservable<DetailTab>('summary');
  const tab = useValue(tab$);
  // Neither chip shows a count; FilterBar still reads one per chip.
  const tabCounts$ = useObservable<Record<DetailTab, number>>({ summary: 0, transcript: 0 });

  // The synced row keeps the title, summary and its progress current while the screen is up.
  const [rows] = useQuery(queries.userRecordings({ limit: RECORDINGS_LIMIT, start: null }));
  const row = rows.find(candidate => candidate.externalId === recordingId);

  const recording = load.state === 'ready' ? load.recording : null;

  useEffect(() => {
    if (!recordingId) return undefined;
    let cancelled = false;
    recordingService.getRecordingDetail(recordingId).then(
      data => {
        if (!cancelled) setLoad({ state: 'ready', recording: data });
      },
      (error: unknown) => {
        logRecordingError('RecordingDetail.load', error);
        if (!cancelled) setLoad({ state: 'failed' });
      },
    );
    return (): void => {
      cancelled = true;
    };
  }, [attempt, recordingId]);

  const hasMedia = recording?.hasRecording === true;
  const recordingType = recording?.recordingType;
  useEffect(() => {
    if (!hasMedia) return undefined;
    let cancelled = false;
    recordingService.downloadRecordingMedia(recordingId, recordingType).then(
      uri => {
        if (!cancelled) setMedia({ state: 'ready', uri });
      },
      (error: unknown) => {
        logRecordingError('RecordingDetail.downloadMedia', error);
        if (!cancelled) setMedia({ state: 'failed' });
      },
    );
    return (): void => {
      cancelled = true;
    };
  }, [hasMedia, recordingId, recordingType]);

  const [message] = useQuery(
    queries.getMessageForActivityV2({ messageId: recording?.messageId ?? '' }),
    { enabled: Boolean(recording?.messageId) },
  );

  const navigation = useNavigation();
  const runAfterClose = useRunAfterClose();
  const [renamed, setRenamed] = useState<string | null>(null);
  const actions = useRecordingActions({
    onRenamed: (_externalId, title) => setRenamed(title),
    // The delete finishes after the tray: by then the user may have left on their own.
    onDeleted: () => {
      if (navigation.isFocused() && router.canGoBack()) router.back();
    },
  });

  // The synced title wins; the rename stands in until the sync brings it.
  const savedTitle = row?.title ?? renamed ?? recording?.title;
  const title = recordingTitleOf(savedTitle);
  const startedAt = row?.startedAt ?? (recording ? Date.parse(recording.startedAt) : null);
  const durationMs = (row ? durationOf(row) : null) ?? recording?.durationMs ?? null;
  const meta = startedAt === null ? '' : recordingMetaOf(startedAt, durationMs, now);
  const thread = useMemo(
    (): RecordingThread | null =>
      (row ? threadOfRow(row) : null) ??
      (recording?.channelId && recording.conversationId
        ? { channelId: recording.channelId, conversationId: recording.conversationId }
        : null),
    [recording, row],
  );

  const target: RecordingTarget | null = recording
    ? {
        externalId: recording.externalId,
        title,
        savedTitle: savedTitle?.trim() || null,
        meta,
        canShare: recording.hasRecording === true,
      }
    : null;

  const askAI = useCallback((): void => {
    if (!recording?.conversationId) return;
    const attachmentIds = (message?.attachments ?? []).map(attachment => attachment.id);
    router.push({
      pathname: '/xyne-ai',
      params: {
        ...channelScopeParams(getChannelById(recording.channelId ?? '')),
        conversationId: recording.conversationId,
        previewText: title,
        ...(attachmentIds.length > 0 ? { attachmentIds: attachmentIds.join(',') } : {}),
      },
    });
  }, [message, recording, router, title]);

  const openThread = useCallback((): void => {
    if (!thread) return;
    router.push({
      pathname: '/chat/[channelId]/[threadId]',
      params: {
        channelId: thread.channelId,
        threadId: thread.conversationId,
        isTranscript: 'false',
      },
    });
  }, [router, thread]);

  const lines = useMemo(() => {
    if (!recording) return [];
    const text =
      recording.hasIdentifiedTranscript && recording.identifiedTranscript
        ? recording.identifiedTranscript
        : recording.transcript;
    return text ? spokenLinesOf(text) : [];
  }, [recording]);

  const summary = row?.aiSummary?.trim() || recording?.aiSummary?.trim() || '';
  const summaryState = summaryStateOf(row?.metadata);

  const renderBody = (playback: RecordingPlayback | null): ReactElement => (
    <>
      <PlayerCard
        playback={playback}
        media={hasMedia ? media.state : 'none'}
        isVideo={recordingType != null && recordingType !== 'AUDIO_ONLY'}
      />
      {/* A View, not a fragment: FilterBar's ScrollView grows by default. */}
      <View>
        <FilterBar
          filters={DETAIL_TABS}
          active$={tab$}
          counts$={tabCounts$}
          onSelect={next => tab$.set(next)}
        />
      </View>
      {tab === 'summary' ? (
        <SummaryCard summary={summary} state={summaryState} />
      ) : (
        <TranscriptCard lines={lines} playback={playback} />
      )}
    </>
  );

  return (
    <View className='flex-1 bg-spaces-background'>
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={{ paddingTop: headerHeight }}
          contentContainerClassName='gap-4 pb-12'
        >
          {load.state === 'loading' ? (
            <View className='items-center py-16'>
              <ActivityIndicator accessibilityLabel='Loading the recording' />
            </View>
          ) : load.state === 'failed' ? (
            <LoadFailed
              onRetry={() => {
                setLoad({ state: 'loading' });
                setAttempt(value => value + 1);
              }}
            />
          ) : (
            <>
              <View
                className='gap-1 px-5 pt-2'
                onLayout={event =>
                  setRevealOffset(event.nativeEvent.layout.y + event.nativeEvent.layout.height)
                }
              >
                <Text
                  accessibilityRole='header'
                  className='text-h2 font-spaces-semibold text-spaces-foreground'
                >
                  {title}
                </Text>
                {meta ? (
                  <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{meta}</Text>
                ) : null}
                {thread ? (
                  <ThreadChip thread={thread} currentUserId={userID} onPress={openThread} />
                ) : null}
              </View>
              {hasMedia && media.state === 'ready' ? (
                <WithRecordingPlayback uri={media.uri} recordingType={recordingType}>
                  {playback => renderBody(playback)}
                </WithRecordingPlayback>
              ) : (
                renderBody(null)
              )}
            </>
          )}
        </Animated.ScrollView>
      </BlurTarget>
      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Go back' onPress={() => router.back()}>
            <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title>{title}</GlassHeader.Title>
        <GlassHeader.Trailing>
          {recording?.conversationId ? (
            <GlassIconButton accessibilityLabel='Ask Xyne about this recording' onPress={askAI}>
              <AccentSparkle />
            </GlassIconButton>
          ) : null}
          {target ? (
            <DropdownMenu>
              <DropdownMenu.Trigger accessibilityLabel='More options'>
                <EllipsisVertical size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content>
                <DropdownMenu.Item
                  icon={Pencil}
                  onSelect={() => runAfterClose(() => actions.rename(target))}
                >
                  Rename
                </DropdownMenu.Item>
                {target.canShare ? (
                  <DropdownMenu.Item
                    icon={Share}
                    onSelect={() => runAfterClose(() => actions.share(target))}
                  >
                    Share…
                  </DropdownMenu.Item>
                ) : null}
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  icon={Trash2}
                  destructive
                  onSelect={() => runAfterClose(() => actions.remove(target))}
                >
                  Delete recording
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu>
          ) : null}
        </GlassHeader.Trailing>
      </GlassHeader>
      {actions.surfaces}
    </View>
  );
}

function AccentSparkle(): ReactElement {
  const accent = colorOf(useCSSVariable(cssVar('accent')));
  return <Sparkle size={ICON_SIZE.md} color={accent} fill={accent} />;
}

function LoadFailed({ onRetry }: { onRetry: () => void }): ReactElement {
  const muted = colorOf(useCSSVariable(cssVar('muted')));
  return (
    <View className='items-center gap-2 px-8 py-16'>
      <CloudOff size={ICON_SIZE.lg} color={muted} />
      <Text className='text-h4 font-spaces-medium text-spaces-foreground'>
        Couldn’t load this recording
      </Text>
      <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
        Check your connection and try again.
      </Text>
      <Pressable
        accessibilityRole='button'
        onPress={onRetry}
        className='mt-2 h-10 justify-center rounded-full bg-spaces-surface px-4 active:opacity-pressed'
      >
        <Text className='text-body-sm font-spaces-medium text-spaces-foreground'>Try again</Text>
      </Pressable>
    </View>
  );
}

function ThreadChip({
  thread,
  currentUserId,
  onPress,
}: {
  thread: RecordingThread;
  currentUserId: string;
  onPress: () => void;
}): ReactElement {
  const place = useRecordingPlace(thread, currentUserId);
  const muted = colorOf(useCSSVariable(cssVar('muted')));
  const Icon = place.icon;
  return (
    <Pressable
      accessibilityRole='link'
      accessibilityLabel={`Open ${place.label}`}
      onPress={onPress}
      className='mt-2 h-8 flex-row items-center gap-1.5 self-start rounded-lg bg-spaces-surface px-2.5 active:opacity-pressed'
    >
      <Icon size={ICON_SIZE.sm} color={muted} />
      <Text
        numberOfLines={1}
        className='shrink text-body-sm font-spaces-medium text-spaces-foreground'
      >
        {place.label}
      </Text>
    </Pressable>
  );
}

function DetailCard({
  header,
  children,
}: {
  header: ReactElement;
  children: ReactElement;
}): ReactElement {
  return (
    <View className='px-3'>
      <MessageCardFrame
        radius={TICKET_CARD_RADIUS}
        innerRadius={TICKET_STUB_RADIUS}
        header={header}
      >
        {children}
      </MessageCardFrame>
    </View>
  );
}

/** Play, the track to drag, where it is and how long, and the speed. */
function PlayerCard({
  playback,
  media,
  isVideo,
}: {
  playback: RecordingPlayback | null;
  media: Media['state'] | 'none';
  isVideo: boolean;
}): ReactElement {
  const [rate, setRate] = useState(1);
  const cycleRate = (): void => {
    const next = nextPlaybackRate(rate);
    setRate(next);
    playback?.setRate(next);
  };
  const label = isVideo ? 'Screen recording' : 'Audio';

  return (
    <DetailCard
      header={
        <PlaceStrip
          icon={isVideo ? MonitorPlay : Mic}
          place={label}
          trailing={
            playback?.status === 'ready' ? (
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={`Playback speed ${rate}×`}
                onPress={cycleRate}
                hitSlop={8}
                className='h-6 justify-center rounded-full bg-spaces-background px-2 active:opacity-pressed'
              >
                <Text className='text-body-xs font-spaces-semibold tabular-nums text-spaces-foreground'>
                  {`${rate}×`}
                </Text>
              </Pressable>
            ) : undefined
          }
        />
      }
    >
      {media === 'none' ? (
        <Text className='px-3.5 py-4 text-body-sm font-spaces-normal text-spaces-muted'>
          Audio isn’t available for this recording yet.
        </Text>
      ) : media === 'failed' || playback?.status === 'error' ? (
        <Text className='px-3.5 py-4 text-body-sm font-spaces-normal text-spaces-muted'>
          Couldn’t load this recording.
        </Text>
      ) : (
        <PlayerControls playback={playback} />
      )}
    </DetailCard>
  );
}

function PlayerControls({ playback }: { playback: RecordingPlayback | null }): ReactElement {
  const onAccent = colorOf(useCSSVariable(cssVar('accent-foreground')));
  const muted = colorOf(useCSSVariable(cssVar('muted')));
  const isLoading = playback === null || playback.status === 'loading';
  const durationMs = playback?.durationMs ?? 0;
  const { displayMs, progress, trackProps } = useScrubTrack({
    positionMs: playback?.positionMs ?? 0,
    durationMs,
    isLoading,
    onSeek: playback?.seek ?? noSeek,
  });
  const PlayIcon = playback?.isPlaying ? Pause : Play;

  return (
    <View className='gap-3 px-3.5 py-3'>
      {playback?.video ? (
        <View
          className='overflow-hidden rounded-xl bg-spaces-backdrop'
          style={{ aspectRatio: 16 / 9 }}
        >
          {playback.video.surface}
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Fullscreen'
            onPress={playback.video.onFullscreen}
            hitSlop={8}
            className='absolute bottom-2 right-2 size-8 items-center justify-center rounded-full bg-spaces-overlay active:opacity-pressed'
          >
            <Maximize size={ICON_SIZE.sm} color={muted} />
          </Pressable>
        </View>
      ) : null}
      <View className='flex-row items-center gap-3'>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={playback?.isPlaying ? 'Pause' : 'Play'}
          disabled={isLoading}
          onPress={playback?.playPause}
          className='size-12 items-center justify-center rounded-full bg-spaces-accent active:opacity-pressed'
        >
          {isLoading ? (
            <ActivityIndicator color={onAccent} />
          ) : (
            <PlayIcon size={ICON_SIZE.md} color={onAccent} fill={onAccent} />
          )}
        </Pressable>
        <View className='min-w-0 flex-1'>
          <View className='h-8 justify-center' {...trackProps}>
            <View
              pointerEvents='none'
              className='h-1 w-full rounded-full bg-spaces-surface-secondary'
            >
              <View
                className='h-1 w-full rounded-full bg-spaces-accent'
                style={{ transform: [{ scaleX: progress }], transformOrigin: 'left' }}
              />
            </View>
          </View>
          <View className='flex-row justify-between'>
            <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
              {formatElapsedTime(displayMs)}
            </Text>
            <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
              {formatElapsedTime(durationMs)}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const SummaryCard = memo(function SummaryCard({
  summary,
  state,
}: {
  summary: string;
  state: SummaryState;
}): ReactElement {
  const body =
    state === 'pending' && !summary
      ? 'Xyne is writing the summary. It shows up here when it’s ready.'
      : state === 'failed' && !summary
        ? 'Couldn’t write a summary for this recording.'
        : summary
          ? null
          : 'No summary for this one.';
  return (
    <DetailCard
      header={
        state === 'failed' && !summary ? (
          <PlaceStrip icon={TriangleAlert} iconToken='warning-soft-foreground' place='Summary' />
        ) : (
          <PlaceStrip
            icon={Sparkle}
            iconToken='accent'
            place='Summary'
            trailing={summary ? 'Written by Xyne' : state === 'pending' ? 'Writing…' : undefined}
          />
        )
      }
    >
      <View className='px-3.5 py-3'>
        {body === null ? (
          <MarkdownSummary summary={summary} palette='spaces' />
        ) : (
          <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{body}</Text>
        )}
      </View>
    </DetailCard>
  );
});

function TranscriptCard({
  lines,
  playback,
}: {
  lines: SpokenLine[];
  playback: RecordingPlayback | null;
}): ReactElement {
  const speakers = speakerCount(lines);
  const canSeek = playback?.status === 'ready';
  const positionMs = playback?.positionMs ?? 0;
  const active = canSeek && (playback.isPlaying || positionMs > 0) ? lineAt(lines, positionMs) : -1;

  // The rows keep one handler while playback ticks, so only the lit line redraws.
  const playbackRef = useRef(playback);
  useEffect(() => {
    playbackRef.current = playback;
  }, [playback]);
  const playFrom = useCallback((line: SpokenLine): void => {
    const current = playbackRef.current;
    if (!current || line.seconds === null) return;
    void Promise.resolve(current.seek(line.seconds * 1000)).then(() => {
      if (!current.isPlaying) current.playPause();
    });
  }, []);

  return (
    <DetailCard
      header={
        <PlaceStrip
          icon={FileText}
          place={
            speakers > 0
              ? `Transcript · ${speakers} speaker${speakers === 1 ? '' : 's'}`
              : 'Transcript'
          }
          trailing={
            canSeek && lines.some(line => line.seconds !== null)
              ? 'Tap a line to play it'
              : undefined
          }
        />
      }
    >
      {lines.length === 0 ? (
        <Text className='px-3.5 py-3 text-body-sm font-spaces-normal text-spaces-muted'>
          No transcript for this one.
        </Text>
      ) : (
        <View className='p-1.5'>
          {lines.map((line, index) => (
            <TranscriptRow
              key={line.key}
              line={line}
              isActive={index === active}
              onPlay={canSeek && line.seconds !== null ? playFrom : undefined}
            />
          ))}
        </View>
      )}
    </DetailCard>
  );
}

const TranscriptRow = memo(function TranscriptRow({
  line,
  isActive,
  onPlay,
}: {
  line: SpokenLine;
  isActive: boolean;
  /** Absent while the line can't be played from. */
  onPlay: ((line: SpokenLine) => void) | undefined;
}): ReactElement {
  const text = line.text ?? line.raw.trim();
  return (
    <Pressable
      accessibilityRole={onPlay ? 'button' : 'text'}
      accessibilityLabel={[line.speaker, line.timestamp, text].filter(Boolean).join(', ')}
      accessibilityHint={onPlay ? 'Plays the recording from here.' : undefined}
      accessibilityState={{ selected: isActive }}
      disabled={!onPlay}
      onPress={onPlay ? (): void => onPlay(line) : undefined}
      className={
        isActive
          ? 'flex-row gap-2.5 rounded-xl bg-spaces-accent-soft p-2'
          : 'flex-row gap-2.5 rounded-xl p-2 active:bg-spaces-fill'
      }
    >
      {line.speaker ? <SpeakerFace name={line.speaker} size='md' /> : null}
      <View className='min-w-0 flex-1 gap-0.5'>
        {line.speaker || line.timestamp ? (
          <View className='flex-row items-baseline gap-2'>
            {line.speaker ? (
              <Text className='text-body-sm font-spaces-semibold text-spaces-foreground'>
                {line.speaker}
              </Text>
            ) : null}
            {line.timestamp ? (
              <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
                {line.timestamp}
              </Text>
            ) : null}
          </View>
        ) : null}
        <Text className='text-body font-spaces-normal text-spaces-foreground'>{text}</Text>
      </View>
    </Pressable>
  );
});
