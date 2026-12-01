import { memo, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  SYSTEM_EVENT_LINE_HEIGHT,
  SYSTEM_EVENT_PADDING_X,
  SYSTEM_EVENT_PADDING_Y,
} from '../constants';
import { lowerMeridiem } from '../model/message-time';
import { systemEventNames, systemEventSegments } from '../model/system-event';

const ROW_STYLE = {
  paddingHorizontal: SYSTEM_EVENT_PADDING_X,
  paddingVertical: SYSTEM_EVENT_PADDING_Y,
} as const;
const LINE_STYLE = { lineHeight: SYSTEM_EVENT_LINE_HEIGHT } as const;

type SystemEventRowProps = {
  paintRow: ChatPaintRow;
  /** The message's raw metadata, for the names it carries. */
  metadata: string | null | undefined;
};

/**
 * A system notice in the room (Figma Widgets "System messages"): one centred
 * quiet line between messages, the people in it a step stronger, the time
 * after a dot. It is not a message, so it has no avatar, header or actions.
 */
export const SystemEventRow = memo(function SystemEventRow({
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
        {segments.map((segment, index) =>
          segment.strong ? (
            <Text key={index} className='font-medium text-spaces-muted'>
              {segment.text}
            </Text>
          ) : (
            segment.text
          ),
        )}
      </Text>
    </View>
  );
});
