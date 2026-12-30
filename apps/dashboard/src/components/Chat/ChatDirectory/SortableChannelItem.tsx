import { memo, useState, type CSSProperties, type ReactElement } from 'react';
import { useDraggable } from '@dnd-kit/core';
import type { ChannelSection } from '@xyne/shared';
import type { VisibleChannel } from '../../../machines/stateMachine';
import ChannelItemV2 from './ChannelItemV2';
import { isDMChannel } from './ChatDirectory.utils';
import { ChannelAgentThreads } from '../ChannelAgentThreads/ChannelAgentThreads';
import {
  useChannelAgentThreadRows,
  useChannelHasAgentThreads,
} from '../../../hooks/useChannelAgentThreads';
import { useShowChannelAgentThreads } from '../../../hooks/useShowChannelAgentThreads';

interface SortableChannelItemProps {
  channel: VisibleChannel;
  unreadCount: number;
  isActive: boolean;
  sections?: ChannelSection[];
  onMoveToSection?: (channelId: string, sectionId: string | null) => void;
}

const SortableChannelItem = memo(
  ({
    channel,
    unreadCount,
    isActive,
    sections,
    onMoveToSection,
  }: SortableChannelItemProps): ReactElement => {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
      id: channel.id,
      data: { type: 'channel' },
    });
    const style: CSSProperties = {
      opacity: isDragging ? 0 : undefined,
    };
    const { showChannelAgentThreads } = useShowChannelAgentThreads();
    const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
    const canShowThreads = showChannelAgentThreads && !isDMChannel(channel.scopeType);
    const hasThreads = useChannelHasAgentThreads(channel.id, canShowThreads);
    const threadsExpanded = hasThreads && (expandedOverride ?? isActive);
    const { rows: threadRows } = useChannelAgentThreadRows(channel.id, threadsExpanded);
    const threadsToggle = hasThreads
      ? {
          expanded: threadsExpanded,
          onToggle: (): void => setExpandedOverride(!threadsExpanded),
        }
      : undefined;

    return (
      <>
        <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
          <ChannelItemV2
            channel={channel}
            unreadCount={unreadCount}
            isActive={isActive}
            {...(sections !== undefined && { sections })}
            {...(onMoveToSection !== undefined && { onMoveToSection })}
            {...(threadsToggle !== undefined && { threadsToggle })}
          />
        </div>
        {threadsExpanded && !isDragging && (
          <ChannelAgentThreads channelId={channel.id} rows={threadRows} />
        )}
      </>
    );
  },
);

SortableChannelItem.displayName = 'SortableChannelItem';

export default SortableChannelItem;
