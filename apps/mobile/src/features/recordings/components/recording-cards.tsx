import { useRouter } from 'expo-router';
import {
  Clock,
  FileText,
  Lock,
  LockOpen,
  Pencil,
  Share,
  Sparkle,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react-native';
import { memo, useEffect, useMemo, type ComponentType, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, type SemanticRole } from '@/src/design-system';
import { htmlToMD } from '@/src/features/chat/v2/components/conversation-composer/utils/htmlToMD';
import { callSummaryFormat } from '@/src/features/call-detail/utils/call-detail-format';
import {
  CARD_STRIP_CLASS,
  HeldCard,
  MenuGlyph,
  PlaceStrip,
  placeIconOf,
  placeText,
} from '@/src/features/conversation/components/card-list';
import { MessageCardFrame } from '@/src/features/conversation/components/cards/message-card-frame';
import {
  TICKET_CARD_RADIUS,
  TICKET_STUB_RADIUS,
} from '@/src/features/conversation/constants/message-rows';
import { clockLabel } from '@/src/features/conversation/model/message-time';
import { colorOf } from '@/src/features/conversation/model/token-color';
import { dayLabel } from '@/src/features/conversation/model/day-sections';
import { useChannelById, useChannelDisplayName } from '@/src/hooks/useChannels';
import { useRecordingStore, useTranscriptStream } from '@/src/hooks/useRecordingStore';
import { ContextMenu } from '@/src/ui/context-menu';
import type { GlyphProps } from '@/src/ui/icons';
import { cn } from '@/src/utils/cn';
import { getInitials } from '@/src/utils/recordingUtils';

import {
  durationOf,
  lengthLabel,
  threadOfRow,
  summaryPreview,
  summaryStateOf,
  type RecordingRow,
  type RecordingThread,
  type SummaryState,
} from '../recordings-utils';
import type { RecordingTarget } from './recording-actions';

/** Where a recording was taken: a thread, or just the user's. */
export type RecordingPlace = {
  icon: ComponentType<GlyphProps>;
  label: string;
};

/** `short` names just the conversation ("# eng-platform"), for where "thread" is already said. */
export function useRecordingPlace(
  thread: RecordingThread | null,
  currentUserId: string,
  short = false,
): RecordingPlace {
  const channel = useChannelById(thread?.channelId ?? '');
  const name = useChannelDisplayName(channel, currentUserId);
  if (!thread) return { icon: Lock, label: 'Personal' };
  return {
    icon: placeIconOf(channel?.scopeType, true),
    label: placeText(channel ? name : 'Thread', channel?.scopeType, !short, short),
  };
}

export const recordingTitleOf = (title: string | null | undefined): string =>
  title?.trim() || 'Untitled recording';

/** "Today, 2:18 pm · 34 min". */
export const recordingMetaOf = (
  startedAt: number,
  durationMs: number | null,
  now: number,
): string =>
  [`${dayLabel(startedAt, now)}, ${clockLabel(new Date(startedAt))}`, lengthLabel(durationMs)]
    .filter(Boolean)
    .join(' · ');

const recordingTargetOf = (row: RecordingRow, now: number): RecordingTarget => ({
  externalId: row.externalId,
  title: recordingTitleOf(row.title),
  savedTitle: row.title?.trim() || null,
  meta: recordingMetaOf(row.startedAt, durationOf(row), now),
  canShare: row.recordingEnabled,
});

/** The card's words for the summary: its opening lines, or where it has got to. */
const summaryLineOf = (row: RecordingRow): string => {
  const summary = row.aiSummary?.trim();
  if (!summary) return '';
  return summaryPreview(callSummaryFormat(summary) === 'html' ? htmlToMD(summary) : summary);
};

export type RecordingCardActions = {
  rename: (target: RecordingTarget) => void;
  share: (target: RecordingTarget) => void;
  remove: (target: RecordingTarget) => void;
};

/** A saved recording: where and when, its title, the summary's first lines, and how long. */
export const RecordingCard = memo(function RecordingCard({
  row,
  now,
  currentUserId,
  actions,
}: {
  row: RecordingRow;
  now: number;
  currentUserId: string;
  actions: RecordingCardActions;
}): ReactElement {
  const router = useRouter();
  const place = useRecordingPlace(threadOfRow(row), currentUserId);
  const target = recordingTargetOf(row, now);
  const summary = summaryLineOf(row);
  const state = summaryStateOf(row.metadata);
  const length = lengthLabel(durationOf(row));
  const time = clockLabel(new Date(row.startedAt));

  const open = (): void =>
    router.push({ pathname: '/recording/[recordingId]', params: { recordingId: row.externalId } });

  return (
    <HeldCard
      onPress={open}
      accessibilityLabel={[
        target.title,
        place.label,
        `${dayLabel(row.startedAt, now)} ${time}`,
        length,
        state === 'pending' ? 'Summary on the way' : state === 'failed' ? 'No summary' : summary,
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint='Opens the recording. Hold for more.'
      header={<PlaceStrip icon={place.icon} place={place.label} trailing={time} />}
      menu={
        <ContextMenu.Content label={`Actions for ${target.title}`}>
          {[
            <ContextMenu.Item
              key='open'
              label='Open recording'
              icon={<MenuGlyph icon={FileText} />}
              onSelect={open}
            />,
            <ContextMenu.Item
              key='rename'
              label='Rename'
              icon={<MenuGlyph icon={Pencil} />}
              onSelect={() => actions.rename(target)}
            />,
            ...(target.canShare
              ? [
                  <ContextMenu.Item
                    key='share'
                    label='Share…'
                    icon={<MenuGlyph icon={Share} />}
                    onSelect={() => actions.share(target)}
                  />,
                ]
              : []),
            <ContextMenu.Separator key='separator' />,
            <ContextMenu.Item
              key='delete'
              label='Delete recording'
              icon={<MenuGlyph icon={Trash2} token='danger' />}
              destructive
              onSelect={() => actions.remove(target)}
            />,
          ]}
        </ContextMenu.Content>
      }
    >
      <View className='px-3.5 py-3'>
        <Text numberOfLines={2} className='text-body font-spaces-semibold text-spaces-foreground'>
          {target.title}
        </Text>
        <SummaryLine state={state} summary={summary} hasTranscript={!!row.transcript} />
        <View className='mt-2.5 h-5 flex-row items-center gap-2.5'>
          {length ? <Fact icon={Clock} label={length} /> : null}
          {row.transcript ? <Fact icon={FileText} label='Transcript' /> : null}
        </View>
      </View>
    </HeldCard>
  );
});

function SummaryLine({
  state,
  summary,
  hasTranscript,
}: {
  state: SummaryState;
  summary: string;
  hasTranscript: boolean;
}): ReactElement {
  if (state === 'pending') {
    return <Note icon={Sparkle} token='accent' label='Writing the summary…' tone='muted' filled />;
  }
  if (state === 'failed') {
    return (
      <Note
        icon={TriangleAlert}
        token='warning-soft-foreground'
        label='Couldn’t write a summary'
        tone='warning'
      />
    );
  }
  return (
    <Text
      numberOfLines={2}
      className={
        summary
          ? 'mt-1 text-body-sm font-spaces-normal text-spaces-muted'
          : 'mt-1 text-body-sm font-spaces-normal text-spaces-subtle'
      }
    >
      {summary || (hasTranscript ? 'No summary for this one' : 'No transcript or summary')}
    </Text>
  );
}

function Note({
  icon,
  token,
  label,
  tone,
  filled = false,
}: {
  icon: LucideIcon;
  token: SemanticRole;
  label: string;
  tone: 'muted' | 'warning';
  filled?: boolean;
}): ReactElement {
  const color = colorOf(useCSSVariable(cssVar(token)));
  const Icon = icon;
  return (
    <View className='mt-1.5 flex-row items-center gap-1.5'>
      <Icon size={ICON_SIZE.xs} color={color} {...(filled ? { fill: color } : {})} />
      <Text
        className={
          tone === 'warning'
            ? 'text-body-sm font-spaces-normal text-spaces-warning-soft-foreground'
            : 'text-body-sm font-spaces-normal text-spaces-muted'
        }
      >
        {label}
      </Text>
    </View>
  );
}

function Fact({ icon, label }: { icon: LucideIcon; label: string }): ReactElement {
  const muted = colorOf(useCSSVariable(cssVar('muted')));
  const Icon = icon;
  return (
    <View className='flex-row items-center gap-1'>
      <Icon size={ICON_SIZE.xs} color={muted} />
      <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
        {label}
      </Text>
    </View>
  );
}

/** 0 to 1 over and over while `active`; back at 0 otherwise. */
function useLoop(active: boolean, durationMs: number): SharedValue<number> {
  const progress = useSharedValue(0);
  useEffect(() => {
    if (!active) {
      cancelAnimation(progress);
      progress.set(0);
      return undefined;
    }
    progress.set(0);
    progress.set(
      withRepeat(
        withTiming(1, {
          duration: durationMs,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.System,
        }),
        -1,
      ),
    );
    return (): void => cancelAnimation(progress);
  }, [active, durationMs, progress]);
  return progress;
}

const WAVE_MS = 900;
const WAVE_REST = 0.35;
const BLINK_MS = 1200;

/** The live dot: blinking while it listens, still while paused. */
export function LiveDot({ active, size }: { active: boolean; size: 'sm' | 'md' }): ReactElement {
  const progress = useLoop(active, BLINK_MS);
  const style = useAnimatedStyle(() => ({
    opacity: active ? 0.25 + 0.75 * (0.5 + 0.5 * Math.cos(2 * Math.PI * progress.get())) : 1,
  }));
  return (
    <Animated.View
      className={cn(
        'rounded-full',
        active ? 'bg-spaces-accent' : 'bg-spaces-subtle',
        size === 'sm' ? 'size-2' : 'size-2.5',
      )}
      style={style}
    />
  );
}

/** Bars that rise and fall while the mic listens. */
export function Waveform({
  bars,
  active,
  height,
  onAccent = false,
}: {
  bars: number;
  active: boolean;
  height: number;
  /** Drawn on an accent fill, in its foreground colour. */
  onAccent?: boolean;
}): ReactElement {
  const progress = useLoop(active, WAVE_MS);
  const offsets = useMemo(() => Array.from({ length: bars }, (_, index) => index / bars), [bars]);
  return (
    <View className='flex-row items-center gap-0.5' style={{ height }}>
      {offsets.map(offset => (
        <WaveBar
          key={offset}
          progress={progress}
          offset={offset}
          active={active}
          onAccent={onAccent}
          height={height * 0.75}
        />
      ))}
    </View>
  );
}

function WaveBar({
  progress,
  offset,
  active,
  onAccent,
  height,
}: {
  progress: SharedValue<number>;
  offset: number;
  active: boolean;
  onAccent: boolean;
  height: number;
}): ReactElement {
  // At rest every bar sits at its lowest, so a paused wave reads as flat.
  const style = useAnimatedStyle(() => ({
    transform: [
      {
        scaleY: active
          ? WAVE_REST +
            (1 - WAVE_REST) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (progress.get() + offset)))
          : WAVE_REST,
      },
    ],
  }));
  return (
    <Animated.View
      className={cn(
        'w-1 rounded-full',
        onAccent ? 'bg-spaces-accent-foreground' : active ? 'bg-spaces-accent' : 'bg-spaces-subtle',
      )}
      style={[{ height }, style]}
    />
  );
}

/** The recording in progress, on top of the list: how it is going and the last things said. */
export function LiveRecordingCard({
  state,
  place,
  startTime,
  title,
}: {
  state: 'starting' | 'recording' | 'paused';
  place: string;
  startTime: number | null;
  title: string;
}): ReactElement {
  // Read here, so a new line redraws this card and not the list around it.
  const { transcripts } = useTranscriptStream();
  // No key came with it: say so, so nobody takes it for a private recording.
  const unencrypted = useRecordingStore(s => s.unencrypted);
  const warning = colorOf(useCSSVariable(cssVar('warning')));
  const lines = transcripts.slice(-2);
  const showsStatusRow = state !== 'recording' || lines.length === 0;
  const lead = state === 'paused' ? 'Paused' : state === 'starting' ? 'Starting' : 'Recording';

  return (
    <MessageCardFrame
      radius={TICKET_CARD_RADIUS}
      innerRadius={TICKET_STUB_RADIUS}
      frameClassName='bg-spaces-accent-soft'
      accessibilityLabel={`${lead}, ${title}${unencrypted ? ', not end-to-end encrypted' : ''}`}
      header={
        <View className={CARD_STRIP_CLASS}>
          <View className='w-4 items-center'>
            <LiveDot active={state === 'recording'} size='sm' />
          </View>
          <Text
            numberOfLines={1}
            className='flex-1 text-body-sm font-spaces-medium text-spaces-muted'
          >
            <Text
              className={
                state === 'paused' ? 'text-spaces-muted' : 'text-spaces-accent-soft-foreground'
              }
            >
              {lead}
            </Text>
            {` · ${place}`}
          </Text>
          {startTime ? (
            <Text className='shrink-0 text-body-xs font-spaces-normal text-spaces-muted'>
              {`Started ${clockLabel(new Date(startTime))}`}
            </Text>
          ) : null}
        </View>
      }
    >
      <View className='px-3.5 py-3'>
        <Text numberOfLines={2} className='text-body font-spaces-semibold text-spaces-foreground'>
          {title}
        </Text>
        {unencrypted ? (
          <View className='mt-1 flex-row items-center gap-1.5'>
            <LockOpen size={ICON_SIZE.xs} color={warning} />
            <Text className='text-body-sm font-spaces-medium text-spaces-warning'>
              Not end-to-end encrypted
            </Text>
          </View>
        ) : null}
        <View className='mt-2 gap-2'>
          {showsStatusRow ? (
            <View className='flex-row items-center gap-2'>
              <Waveform bars={3} active={state === 'recording'} height={ICON_SIZE.sm} />
              <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
                {state === 'paused' ? 'Mic paused' : 'Listening…'}
              </Text>
            </View>
          ) : null}
          {lines.map(line => (
            <LiveLine key={line.id} speaker={line.speaker} text={line.text} />
          ))}
        </View>
      </View>
    </MessageCardFrame>
  );
}

function LiveLine({ speaker, text }: { speaker: string; text: string }): ReactElement {
  return (
    <View className='flex-row gap-2'>
      <SpeakerFace name={speaker} size='sm' />
      <Text
        numberOfLines={2}
        className='min-w-0 flex-1 text-body-sm font-spaces-normal text-spaces-muted'
      >
        <Text className='font-spaces-semibold text-spaces-foreground'>{speaker.split(' ')[0]}</Text>
        {` ${text}`}
      </Text>
    </View>
  );
}

/** A speaker's initials in a circle: a transcript names people, not accounts. */
export function SpeakerFace({ name, size }: { name: string; size: 'sm' | 'md' }): ReactElement {
  return (
    <View
      className={cn(
        'items-center justify-center rounded-full bg-spaces-surface-secondary',
        size === 'sm' ? 'size-5' : 'size-6',
      )}
    >
      <Text
        className='text-body-2xs font-spaces-semibold text-spaces-foreground'
        maxFontSizeMultiplier={1}
      >
        {getInitials(name)}
      </Text>
    </View>
  );
}
