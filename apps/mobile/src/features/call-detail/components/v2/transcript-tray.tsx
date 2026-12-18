import { Share as ShareIcon } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, Pressable, Share, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar, useIsDark } from '@/src/design-system';
import { CheckGlyph, ChevronDownGlyph, MessageGlyph } from '@/src/ui/icons';
import { Tray, useTray, useTrayBodySpace } from '@/src/ui/tray';
import { BackHeader, OptionRow } from '@/src/ui/tray/parts';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import {
  ORIGINAL_TRANSCRIPT_LANGUAGE,
  TRANSCRIPT_LANGUAGES,
  useTranscriptTranslation,
  type TranscriptState,
} from '../../hooks/use-transcript-translation';
import {
  findIndexByTimeSeconds,
  findTranscriptTargetIndex,
  parseTranscript,
  type TranscriptLine,
} from '../../utils/call-detail-format';
import type { TranscriptTarget } from '../transcript-sheet';

const TRANSCRIPT_VIEW = 'transcript';
const LANGUAGE_VIEW = 'language';
const DARK_BACKDROP_OPACITY = 0.6;
/** The tray springs open first; the jump to a line waits for it. */
const SCROLL_DELAY_MS = 350;
/** Where a line jumped to sits: a third of the way down, with what led to it above. */
const TARGET_POSITION = 0.3;

const SPEAKER_COLORS = ['#2563EB', '#059669', '#7C3AED', '#DB2777', '#D97706', '#0891B2'] as const;

const languageLabel = (code: string): string =>
  TRANSCRIPT_LANGUAGES.find(option => option.code === code)?.label ?? code;

/**
 * A call's transcript, in a tray from Call details, at the tray's full
 * height. Opened from a mark, a to-do or a citation, it jumps to that line
 * and highlights it. The language button morphs the tray into a list of
 * languages to translate it into; share and the call's thread sit beside it.
 */
export function TranscriptTray({
  open,
  onOpenChange,
  callExternalId,
  title,
  target,
  markedMomentSeconds,
  onOpenThread,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  callExternalId: string;
  title: string;
  target: TranscriptTarget | null;
  markedMomentSeconds: readonly number[];
  /** Null when you can't open the call's thread. */
  onOpenThread: (() => void) | null;
}): ReactElement {
  const isDark = useIsDark();
  const pageColor = useCSSVariable(
    cssVar(isDark ? 'background' : 'background-secondary'),
  ) as string;
  // Kept across opens, with what it has loaded, so reopening is instant.
  const [language, setLanguage] = useState(ORIGINAL_TRANSCRIPT_LANGUAGE);
  const transcript = useTranscriptTranslation(callExternalId, language, open);

  return (
    <Tray.Root open={open} onOpenChange={onOpenChange} defaultView={TRANSCRIPT_VIEW}>
      <Tray.Content
        backgroundColor={pageColor}
        // A dark page is near black, so the usual dimming barely shows and the tray blends into it.
        {...(isDark ? { backdropOpacity: DARK_BACKDROP_OPACITY } : {})}
      >
        {open ? (
          <Tray.Body>
            <Tray.View name={TRANSCRIPT_VIEW} style={{ flexShrink: 1 }}>
              <TranscriptView
                title={title}
                language={language}
                transcript={transcript}
                target={target}
                markedMomentSeconds={markedMomentSeconds}
                onOpenThread={onOpenThread}
              />
            </Tray.View>
            <Tray.View name={LANGUAGE_VIEW} style={{ flexShrink: 1 }}>
              <LanguageView language={language} onPick={setLanguage} />
            </Tray.View>
          </Tray.Body>
        ) : null}
      </Tray.Content>
    </Tray.Root>
  );
}

function TranscriptView({
  title,
  language,
  transcript,
  target,
  markedMomentSeconds,
  onOpenThread,
}: {
  title: string;
  language: string;
  transcript: TranscriptState;
  target: TranscriptTarget | null;
  markedMomentSeconds: readonly number[];
  onOpenThread: (() => void) | null;
}): ReactElement {
  const { setView } = useTray();
  const height = useTrayBodySpace(0);
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const listRef = useRef<FlatList<TranscriptLine>>(null);

  const lines = useMemo(() => parseTranscript(transcript.text ?? ''), [transcript.text]);
  const speakerOrder = useMemo(() => {
    const order = new Map<string, number>();
    for (const line of lines) {
      if (line.speaker && !order.has(line.speaker)) order.set(line.speaker, order.size);
    }
    return order;
  }, [lines]);
  const momentIndices = useMemo(() => {
    const set = new Set<number>();
    for (const seconds of markedMomentSeconds) {
      const index = findIndexByTimeSeconds(lines, seconds);
      if (index >= 0) set.add(index);
    }
    return set;
  }, [lines, markedMomentSeconds]);
  const targetIndex = useMemo(
    () => (target ? findTranscriptTargetIndex(lines, target) : -1),
    [lines, target],
  );

  useEffect(() => {
    if (targetIndex < 0) return;
    const timeout = setTimeout(() => {
      listRef.current?.scrollToIndex({
        index: targetIndex,
        animated: true,
        viewPosition: TARGET_POSITION,
      });
    }, SCROLL_DELAY_MS);
    return (): void => clearTimeout(timeout);
  }, [targetIndex, target?.nonce]);

  const share = (): void => {
    if (!transcript.text) return;
    void Share.share({ message: transcript.text, title: `Transcript – ${title}` });
  };

  const renderItem = useCallback(
    ({ item, index }: { item: TranscriptLine; index: number }): ReactElement => {
      const previous = index > 0 ? lines[index - 1] : undefined;
      return (
        <TranscriptLineRow
          line={item}
          continues={Boolean(item.speaker) && previous?.speaker === item.speaker}
          speakerColor={
            SPEAKER_COLORS[(speakerOrder.get(item.speaker ?? '') ?? 0) % SPEAKER_COLORS.length] ??
            SPEAKER_COLORS[0]
          }
          marked={momentIndices.has(index)}
          highlight={index === targetIndex ? (target?.tone ?? 'citation') : null}
        />
      );
    },
    [lines, momentIndices, speakerOrder, target?.tone, targetIndex],
  );

  return (
    <View style={{ height, flexShrink: 1 }}>
      <View className='flex-row items-center gap-2 px-4 pb-3 pt-5'>
        <View className='min-w-0 flex-1 gap-0.5 pl-1'>
          <Text
            accessibilityRole='header'
            className='text-h3 font-spaces-semibold text-spaces-foreground'
          >
            Transcript
          </Text>
          <Text numberOfLines={1} className='text-body-sm font-spaces-normal text-spaces-muted'>
            {title}
          </Text>
        </View>
        {onOpenThread ? (
          <RoundButton label='Open the call thread' onPress={onOpenThread}>
            <MessageGlyph size={ICON_SIZE.md} color={foreground} />
          </RoundButton>
        ) : null}
        <RoundButton label='Share the transcript' disabled={!transcript.text} onPress={share}>
          <ShareIcon size={ICON_SIZE.md} color={foreground} strokeWidth={1.6} />
        </RoundButton>
      </View>

      <View className='flex-row items-center gap-2 px-4 pb-3'>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={`Language: ${languageLabel(language)}`}
          accessibilityHint='Translates the transcript'
          onPress={() => {
            void haptics.buttonTap();
            setView(LANGUAGE_VIEW);
          }}
          className='h-8 flex-row items-center gap-1 rounded-full bg-spaces-background pl-3 pr-2 active:opacity-pressed dark:bg-spaces-surface'
        >
          <Text className='text-body-xs font-spaces-medium text-spaces-foreground'>
            {languageLabel(language)}
          </Text>
          {transcript.isTranslating ? (
            <ActivityIndicator size='small' color={muted} style={{ transform: [{ scale: 0.7 }] }} />
          ) : (
            <ChevronDownGlyph size={ICON_SIZE.sm} color={muted} />
          )}
        </Pressable>
        {transcript.error && transcript.text ? (
          <Pressable
            accessibilityRole='button'
            onPress={transcript.retry}
            hitSlop={6}
            className='min-w-0 flex-1 active:opacity-pressed'
          >
            <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-muted'>
              {`${transcript.error} `}
              <Text className='font-spaces-semibold text-spaces-accent-soft-foreground'>
                Try again
              </Text>
            </Text>
          </Pressable>
        ) : null}
      </View>

      <View className='h-px bg-spaces-separator' />

      {transcript.isLoading ? (
        <View className='flex-1 items-center justify-center gap-3'>
          <ActivityIndicator color={muted} />
          <Text className='text-body-sm font-spaces-normal text-spaces-muted'>
            Loading the transcript…
          </Text>
        </View>
      ) : transcript.error && !transcript.text ? (
        <View className='flex-1 items-center justify-center gap-3 px-8'>
          <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
            {transcript.error}
          </Text>
          <Pressable
            accessibilityRole='button'
            onPress={() => {
              void haptics.buttonTap();
              transcript.retry();
            }}
            className='h-9 justify-center rounded-full bg-spaces-fill px-4 active:opacity-pressed'
          >
            <Text className='text-body-xs font-spaces-medium text-spaces-foreground'>
              Try again
            </Text>
          </Pressable>
        </View>
      ) : lines.length === 0 ? (
        <View className='flex-1 items-center justify-center px-8'>
          <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
            No transcript for this call.
          </Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={lines}
          keyExtractor={(_line, index) => String(index)}
          renderItem={renderItem}
          bounces={false}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingTop: 6, paddingBottom: 24 }}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            // Lines are of any height, so the list can't scroll to one it hasn't drawn. Get close, then land.
            listRef.current?.scrollToOffset({
              offset: Math.max(0, index * averageItemLength - 120),
              animated: false,
            });
            setTimeout(
              () =>
                listRef.current?.scrollToIndex({
                  index,
                  animated: true,
                  viewPosition: TARGET_POSITION,
                }),
              120,
            );
          }}
        />
      )}
    </View>
  );
}

function TranscriptLineRow({
  line,
  continues,
  speakerColor,
  marked,
  highlight,
}: {
  line: TranscriptLine;
  /** The same speaker as the line before: no name over it, and no gap. */
  continues: boolean;
  speakerColor: string;
  /** A moment someone marked during the call starts here. */
  marked: boolean;
  highlight: 'citation' | 'marker' | null;
}): ReactElement {
  return (
    <View>
      {marked ? (
        <View className='flex-row items-center gap-2 px-5 pb-1 pt-3'>
          <View className='h-px flex-1 bg-spaces-separator' />
          <View className='size-2 rounded-[3px] bg-spaces-muted' />
          <Text className='text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'>
            Marked moment
          </Text>
          <View className='h-px flex-1 bg-spaces-separator' />
        </View>
      ) : null}
      <View
        className={cn(
          'mx-3 rounded-xl px-2.5 py-1.5',
          !continues && 'mt-2',
          highlight === 'marker' && 'bg-spaces-warning-soft',
          highlight === 'citation' && 'bg-spaces-fill',
        )}
      >
        {line.speaker && !continues ? (
          <View className='mb-0.5 flex-row items-baseline gap-2'>
            <Text className='text-body-sm font-spaces-semibold' style={{ color: speakerColor }}>
              {line.speaker}
            </Text>
            {line.timestamp ? (
              <Text className='text-body-xs font-spaces-normal tabular-nums text-spaces-muted'>
                {line.timestamp}
              </Text>
            ) : null}
          </View>
        ) : null}
        <Text selectable className='text-body font-spaces-normal text-spaces-foreground'>
          {line.text ?? line.raw}
        </Text>
      </View>
    </View>
  );
}

function LanguageView({
  language,
  onPick,
}: {
  language: string;
  onPick: (code: string) => void;
}): ReactElement {
  const { goBack } = useTray();
  const accent = useCSSVariable(cssVar('accent')) as string;
  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title='Transcript language' onBack={goBack} />
      {TRANSCRIPT_LANGUAGES.map(option => {
        const chosen = option.code === language;
        return (
          <OptionRow
            key={option.code}
            label={option.label}
            highlighted={chosen}
            trailing={chosen ? <CheckGlyph size={ICON_SIZE.md} color={accent} /> : null}
            onPress={() => {
              onPick(option.code);
              goBack();
            }}
          />
        );
      })}
    </View>
  );
}

function RoundButton({
  label,
  disabled = false,
  onPress,
  children,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  children: ReactElement;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={6}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className={cn(
        'size-10 items-center justify-center rounded-full bg-spaces-background active:opacity-pressed dark:bg-spaces-surface',
        disabled && 'opacity-40',
      )}
    >
      {children}
    </Pressable>
  );
}
