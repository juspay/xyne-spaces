import { memo, type CSSProperties, type ReactElement } from 'react';
import { useDraggable } from '@dnd-kit/core';
import type { VisibleChannel } from '../../../machines/stateMachine';
import ChannelItemV2 from './ChannelItemV2';

interface SortableChannelItemProps {
  channel: VisibleChannel;
  unreadCount: number;
  isActive: boolean;
  hasSections?: boolean;
  onMoveToSection?: (channelId: string, sectionId: string | null) => void;
}

const SortableChannelItem = memo(
  ({
    channel,
    unreadCount,
    isActive,
    hasSections,
    onMoveToSection,
  }: SortableChannelItemProps): ReactElement => {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
      id: channel.id,
      data: { type: 'channel' },
    });
    const style: CSSProperties = {
      opacity: isDragging ? 0 : undefined,
    };

    return (
      <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
        <ChannelItemV2
          channel={channel}
          unreadCount={unreadCount}
          isActive={isActive}
          {...(hasSections !== undefined && { hasSections })}
          {...(onMoveToSection !== undefined && { onMoveToSection })}
        />
      </div>
    );
  },
);

SortableChannelItem.displayName = 'SortableChannelItem';

export default SortableChannelItem;
