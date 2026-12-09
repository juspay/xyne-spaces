import { memo, useCallback, useMemo, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  SYSTEM_EVENT_LINE_HEIGHT,
  SYSTEM_EVENT_PADDING_X,
  SYSTEM_EVENT_PADDING_Y,
  SYSTEM_GROUP_GAP,
} from '../constants/message-rows';
import { lowerMeridiem } from '../model/message-time';
import {
  groupedEventSegments,
  systemEventNames,
  systemEventSegments,
  type SystemEventSegment,
} from '../model/system-event';
import { ChevronDownIcon } from './conversation-icons';
import { useConversationPalette } from './conversation-palette';

const ROW_STYLE = {
  paddingHorizontal: SYSTEM_EVENT_PADDING_X,
  paddingVertical: SYSTEM_EVENT_PADDING_Y,
} as const;
const LINE_STYLE = { lineHeight: SYSTEM_EVENT_LINE_HEIGHT } as const;
const GROUP_ROW_STYLE = { ...ROW_STYLE, gap: SYSTEM_GROUP_GAP } as const;
const WORDS_STYLE = { ...LINE_STYLE, flexShrink: 1 } as const;
const CHEVRON_UP_STYLE = { transform: [{ rotate: '180deg' }] } as const;

type SystemEventRowProps = {
  paintRow: ChatPaintRow;
  /** The message's raw metadata, for the names it carries. */
  metadata: string | null | undefined;
};

/**
 * A system notice in the conversation (Figma Widgets "System messages"): one centred
 * quiet line between messages, the people in it a step stronger, the time
 * after a dot. It is not a message, so it has no avatar, header or actions.
 */
const SystemEventRow = memo(function SystemEventRow({
  paintRow,
  metadata,
}: SystemEventRowProps): ReactElement {
  const text = (paintRow.body?.plainText ?? paintRow.plainPreviewText).trim();
  const segments = useMemo(
    () => systemEventSegments(text, systemEventNames(metadata), lowerMeridiem(paintRow.timeLabel)),
    [metadata, paintRow.timeLabel, text],
  );

  return (
    <View style={ROW_STYLE}>
      <Text className='text-center text-[12px] text-spaces-subtle' style={LINE_STYLE}>
        {renderSegments(segments)}
      </Text>
    </View>
  );
});

function renderSegments(segments: readonly SystemEventSegment[]): (ReactElement | string)[] {
  return segments.map((segment, index) =>
    segment.strong ? (
      <Text key={index} className='font-medium text-spaces-muted'>
        {segment.text}
      </Text>
    ) : (
      segment.text
    ),
  );
}

type SystemEvent = { paint: ChatPaintRow; metadata: string | null | undefined };

/**
 * System notices that fold into one line (Figma Widgets "System messages"):
 * one message naming many people, or a run of joins. Collapsed it is "Meera,
 * Ravi and 2 others joined ⌄ · 10:06 am", the time the latest event's (Figma
 * does not say which). A tap unfolds each event as its own line under it.
 * Anything that does not fold draws its own lines.
 */
export const SystemEventGroup = memo(function SystemEventGroup({
  events,
}: {
  /** The grouped messages, oldest first. */
  events: readonly SystemEvent[];
}): ReactElement {
  const { subtle } = useConversationPalette();
  const words = useMemo(() => groupedEventSegments(events.map(event => event.metadata)), [events]);
  // Keyed by the head row, so a recycled row does not open on another group.
  const headId = events[0]?.paint.rowId ?? null;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const isExpanded = headId !== null && expandedId === headId;
  const toggle = useCallback(
    (): void => setExpandedId(isExpanded ? null : headId),
    [headId, isExpanded],
  );
  const lines = events.map(event => (
    <SystemEventRow key={event.paint.rowId} paintRow={event.paint} metadata={event.metadata} />
  ));
  if (!words) return <>{lines}</>;

  const time = lowerMeridiem(events.at(-1)?.paint.timeLabel ?? '');
  const timeText = time ? ` · ${time}` : '';
  return (
    <View>
      <Pressable
        onPress={toggle}
        className='flex-row items-center justify-center'
        style={GROUP_ROW_STYLE}
        accessibilityRole='button'
        accessibilityLabel={`${words.map(segment => segment.text).join('')}${timeText}`}
        accessibilityState={{ expanded: isExpanded }}
      >
        <Text className='text-[12px] text-spaces-subtle' style={WORDS_STYLE} numberOfLines={1}>
          {renderSegments(words)}
        </Text>
        <View style={isExpanded ? CHEVRON_UP_STYLE : undefined}>
          <ChevronDownIcon color={subtle} />
        </View>
        {timeText ? (
          <Text className='text-[12px] text-spaces-subtle' style={LINE_STYLE}>
            {timeText}
          </Text>
        ) : null}
      </Pressable>
      {isExpanded ? lines : null}
    </View>
  );
});
