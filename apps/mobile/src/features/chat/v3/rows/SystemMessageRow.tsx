import { CircleDot } from 'lucide-react-native';
import { useContext, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cn } from '@/src/utils/cn';
import type { ChatMessageRow } from '../model/chatRow.types';
import { useChatRenderTokens } from '../theme/ChatRenderProvider';
import { InlineRichText } from './InlineRichText';
import { TicketActivityNeighborsContext } from './ticketActivityGrouping';
import { FlowSystemMessageCard } from './parts/FlowSystemMessageCard';
import { NonParticipantMessageCard } from './parts/NonParticipantMessageCard';

type SystemMessageRowProps = {
  row: ChatMessageRow;
};

/** v2 `TicketActivityTimelineRow`: dot, connector to adjacent activity, text, time. */
function TicketActivityTimelineRow({ row }: SystemMessageRowProps): ReactElement {
  const { model } = row;
  const { actionPrimaryColor } = useChatRenderTokens();
  const textColor = useCSSVariable('--color-secondary-foreground') as string;
  const neighbors = useContext(TicketActivityNeighborsContext).get(model.conversationId);
  return (
    <View
      className={cn(
        'flex-row gap-2.5',
        neighbors?.previous ? '' : 'mt-2',
        neighbors?.next ? '' : 'mb-4',
      )}
    >
      <View className='w-5 items-center self-stretch'>
        <CircleDot size={16} color={actionPrimaryColor} strokeWidth={2.25} />
        {neighbors?.next ? <View className='my-1 w-px flex-1 bg-border' /> : null}
      </View>
      <View className='min-w-0 flex-1 flex-row items-start gap-2 pb-4'>
        <View className='min-w-0 flex-1'>
          <InlineRichText
            markdown={model.body.markdown}
            viewerId={model.viewerId}
            color={textColor}
            compact
          />
        </View>
        <Text className='shrink-0 text-xs text-secondary-foreground'>{model.timeLabel}</Text>
      </View>
    </View>
  );
}

/**
 * v2 parity (`message-row.tsx` SYSTEM branch): join/add/leave sit in the
 * `conversation-composer-system-*` pill, not as bare muted caption text.
 */
export function SystemMessageRow({ row }: SystemMessageRowProps): ReactElement {
  if (row.model.isTicketActivity && row.model.body.markdown.trim()) {
    return <TicketActivityTimelineRow row={row} />;
  }

  if (row.model.nonParticipantPreview) {
    return <NonParticipantMessageCard row={row} />;
  }

  if (row.model.isFlowJson && row.model.body.flowParts.length > 0) {
    return (
      <View className='py-1 flex-row justify-center'>
        <FlowSystemMessageCard row={row} />
      </View>
    );
  }

  const text = row.model.body.plainText || row.model.body.markdown;
  if (!text.trim()) {
    return <View style={{ height: 8 }} />;
  }

  return (
    <View className='py-1 flex-row justify-center'>
      <View className='my-4 max-w-[95%] self-center rounded-lg bg-conversation-composer-system-bg p-1.5 light:shadow-[0px_1px_0.5px_0px_rgba(0,0,0,0.06)]'>
        <Text className='text-center text-xs font-medium leading-5 tracking-[-0.16px] text-conversation-composer-system-text'>
          {text}
        </Text>
      </View>
    </View>
  );
}
