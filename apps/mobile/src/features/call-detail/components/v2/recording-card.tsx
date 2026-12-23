import { Pause, Play } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type WithTimingConfig,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { ChevronRightGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import {
  MARK_LABEL,
  firstMarkIndex,
  recordedSeconds,
  trackMarks,
  trackSegments,
  type TrackMark,
} from '../../model/recording-track';
import {
  formatOffset,
  type MarkedItem,
  type MarkedItemType,
  type RecordedSpan,
} from '../../utils/call-detail-format';

const TRACK_HEIGHT = 8;
const MARK = 9;
const MARK_CHOSEN = 13;
const PLAYHEAD_WIDTH = 3;
const MOVE = { duration: DURATION.normal } satisfies WithTimingConfig;
/** Marks are small; their touch area reaches up and down past them. */
const MARK_HIT = { top: 14, bottom: 14, left: 4, right: 4 };

/** Decisions in blue, action items in orange, marked moments in grey. */
function useMarkColors(): Record<MarkedItemType, string> {
  const decision = useCSSVariable(cssVar('link')) as string;
  const action = useCSSVariable(cssVar('warning')) as string;
  const moment = useCSSVariable(cssVar('muted')) as string;
  return useMemo(() => ({ decision, action, moment }), [decision, action, moment]);
}

/**
 * The call's recording and what was marked in it, on one track the length of
 * the call: recorded stretches are accent bars, and decisions, action items
 * and marked moments are dots above it. Tapping a dot shows what it was and
 * moves the playhead there; play opens the part that holds it.
 */
export function RecordingCard({
  spanSeconds,
  spans,
  items,
  isPlaying,
  onPlay,
  onOpenMark,
}: {
  spanSeconds: number;
  spans: readonly RecordedSpan[];
  items: readonly MarkedItem[];
  isPlaying: boolean;
  /** Plays the part that holds `seconds`. */
  onPlay: (seconds: number) => void;
  onOpenMark: (item: MarkedItem) => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accentSoftForeground = useCSSVariable(cssVar('accent-soft-foreground')) as string;
  const markColors = useMarkColors();

  const marks = useMemo(() => trackMarks(items, spanSeconds), [items, spanSeconds]);
  const segments = useMemo(() => trackSegments(spans, spanSeconds), [spans, spanSeconds]);
  const [chosen, setChosen] = useState<number | null>(() => firstMarkIndex(items));
  useEffect(() => {
    if (chosen !== null && chosen >= items.length) setChosen(firstMarkIndex(items));
  }, [chosen, items]);
  const chosenMark = chosen === null ? null : (marks[chosen] ?? null);

  const hasRecording = spans.length > 0;
  const recorded = recordedSeconds(spans);
  const subtitle = hasRecording
    ? spans.length === 1
      ? `${formatOffset(recorded)} recorded`
      : `${spans.length} parts · ${formatOffset(recorded)} recorded`
    : `${marks.length} ${marks.length === 1 ? 'mark' : 'marks'} · nothing recorded`;
  const headSeconds = chosenMark?.timestampSeconds ?? spans[0]?.startSeconds ?? 0;

  const [trackWidth, setTrackWidth] = useState(0);
  const head = useSharedValue(0);
  useEffect(() => {
    const target = (chosenMark?.at ?? segments[0]?.start ?? 0) * trackWidth;
    head.set(trackWidth > 0 ? withTiming(target, MOVE) : target);
  }, [chosenMark?.at, head, segments, trackWidth]);
  const headStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: head.get() - PLAYHEAD_WIDTH / 2 }],
  }));

  const kinds = (['decision', 'action', 'moment'] as const).filter(kind =>
    marks.some(mark => mark.type === kind),
  );

  return (
    <View className='mx-4 gap-3 rounded-2xl bg-spaces-background px-4 pb-4 pt-3.5 dark:bg-spaces-surface'>
      <View className='flex-row items-center gap-3'>
        {hasRecording ? (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={isPlaying ? 'Playing the recording' : 'Play the recording'}
            onPress={() => {
              void haptics.buttonTap();
              onPlay(headSeconds);
            }}
            className='size-10 items-center justify-center rounded-full bg-spaces-accent-soft active:opacity-pressed'
          >
            {isPlaying ? (
              <Pause size={ICON_SIZE.sm} color={accentSoftForeground} fill={accentSoftForeground} />
            ) : (
              <Play size={ICON_SIZE.sm} color={accentSoftForeground} fill={accentSoftForeground} />
            )}
          </Pressable>
        ) : null}
        <View className='min-w-0 flex-1 gap-px'>
          <Text className='text-body font-spaces-semibold text-spaces-foreground'>
            {hasRecording ? 'Recording' : 'Timeline'}
          </Text>
          <Text className='text-body-xs font-spaces-normal text-spaces-muted'>{subtitle}</Text>
        </View>
        <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
          {`${formatOffset(headSeconds)} / ${formatOffset(spanSeconds)}`}
        </Text>
      </View>

      <View className='gap-1.5'>
        <View className='h-[18px]'>
          {marks.map((mark, index) => (
            <MarkDot
              key={`${mark.type}:${mark.timestampSeconds}:${index}`}
              mark={mark}
              color={markColors[mark.type]}
              chosen={index === chosen}
              onPress={() => {
                void haptics.selection();
                setChosen(index);
              }}
            />
          ))}
        </View>
        <View
          onLayout={(event: LayoutChangeEvent) => setTrackWidth(event.nativeEvent.layout.width)}
          className='rounded-full bg-spaces-fill'
          style={{ height: TRACK_HEIGHT }}
        >
          {segments.map(segment => (
            <View
              key={segment.recordingId}
              className='absolute inset-y-0 rounded-full bg-spaces-accent'
              style={{
                left: `${segment.start * 100}%`,
                width: `${segment.width * 100}%`,
                opacity: 0.7,
              }}
            />
          ))}
          {hasRecording || chosenMark ? (
            <Animated.View
              pointerEvents='none'
              className='absolute left-0 rounded-sm bg-spaces-foreground'
              style={[{ top: -4, width: PLAYHEAD_WIDTH, height: TRACK_HEIGHT + 8 }, headStyle]}
            />
          ) : null}
        </View>
        <View className='flex-row justify-between'>
          <Text className='text-body-xs tabular-nums text-spaces-muted'>0:00</Text>
          <Text className='text-body-xs tabular-nums text-spaces-muted'>
            {formatOffset(spanSeconds / 2)}
          </Text>
          <Text className='text-body-xs tabular-nums text-spaces-muted'>
            {formatOffset(spanSeconds)}
          </Text>
        </View>
      </View>

      {chosenMark ? (
        <Pressable
          accessibilityRole='button'
          accessibilityHint='Opens the transcript at this moment'
          onPress={() => {
            void haptics.buttonTap();
            onOpenMark(chosenMark);
          }}
          className='flex-row items-start gap-2.5 rounded-xl bg-spaces-background-secondary px-3 py-2.5 active:opacity-pressed dark:bg-spaces-background'
        >
          <View
            className='mt-1.5 size-2 rounded-[3px]'
            style={{ backgroundColor: markColors[chosenMark.type] }}
          />
          <View className='min-w-0 flex-1 gap-0.5'>
            <Text className='text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
              {`${MARK_LABEL[chosenMark.type]} · ${formatOffset(chosenMark.timestampSeconds)}`}
            </Text>
            <Text className='text-body-sm font-spaces-normal text-spaces-foreground'>
              {chosenMark.text || 'No words were said here yet.'}
            </Text>
          </View>
          <View className='self-center'>
            <ChevronRightGlyph size={ICON_SIZE.sm} color={muted} />
          </View>
        </Pressable>
      ) : null}

      {kinds.length > 0 || hasRecording ? (
        <View className='flex-row flex-wrap gap-x-3.5 gap-y-1.5'>
          {kinds.map(kind => (
            <View key={kind} className='flex-row items-center gap-1.5'>
              <View
                className='size-2 rounded-[3px]'
                style={{ backgroundColor: markColors[kind] }}
              />
              <Text className='text-body-xs text-spaces-muted'>{MARK_LABEL[kind]}</Text>
            </View>
          ))}
          {hasRecording ? (
            <View className='flex-row items-center gap-1.5'>
              <View
                className='h-1.5 w-3.5 rounded-full bg-spaces-accent'
                style={{ opacity: 0.7 }}
              />
              <Text className='text-body-xs text-spaces-muted'>Recorded</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function MarkDot({
  mark,
  color,
  chosen,
  onPress,
}: {
  mark: TrackMark;
  color: string;
  chosen: boolean;
  onPress: () => void;
}): ReactElement {
  // A ring the card's colour lifts the dot off whatever it overlaps.
  const isDark = useIsDark();
  const card = useCSSVariable(cssVar(isDark ? 'surface' : 'background')) as string;
  const scale = useSharedValue(chosen ? 1 : MARK / MARK_CHOSEN);
  useEffect(() => {
    scale.set(withTiming(chosen ? 1 : MARK / MARK_CHOSEN, MOVE));
  }, [chosen, scale]);
  const dotStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={`${MARK_LABEL[mark.type]} at ${formatOffset(mark.timestampSeconds)}`}
      accessibilityState={{ selected: chosen }}
      hitSlop={MARK_HIT}
      onPress={onPress}
      className='absolute top-0 h-[18px] w-[18px] items-center justify-center'
      style={{ left: `${mark.at * 100}%`, marginLeft: -9 }}
    >
      <Animated.View
        style={[
          {
            width: MARK_CHOSEN,
            height: MARK_CHOSEN,
            borderRadius: MARK_CHOSEN / 2,
            backgroundColor: color,
            borderWidth: 2,
            borderColor: card,
          },
          dotStyle,
        ]}
      />
    </Pressable>
  );
}
