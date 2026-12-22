import { memo, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { MessageAttachmentsGrid } from '@/src/components/chat/all-threads-list/message-attachments-grid';
import { ActivityMessageBody } from '@/src/features/activity/components/activity-body';
import { Avatar } from '@/src/ui';

import type { ThreadCardMessage } from '../hooks/use-thread-card';
import { messageTimeLabel } from '../model/thread-card';

/** The face's slot; the card indents its links and actions by it plus the gap. */
export const MESSAGE_FACE = 36;

/**
 * One message of a thread card: face, name and time, then the text clamped
 * and its attachments. A mention of you shows as the highlighted name the
 * conversation screen draws, and nothing else marks it.
 */
export const ThreadMessageRow = memo(function ThreadMessageRow({
  message,
  conversationId,
  now,
  lines,
}: {
  message: ThreadCardMessage;
  conversationId: string;
  now: number;
  lines: number;
}): ReactElement {
  const userIds = useMemo(() => [message.senderId], [message.senderId]);
  const time = messageTimeLabel(message.createdAt, now);

  return (
    <View className='flex-row gap-2.5'>
      <Avatar userIds={userIds} size={MESSAGE_FACE} />
      <View className='min-w-0 flex-1 gap-0.5'>
        <Text numberOfLines={1} className='text-h4 font-spaces-semibold text-spaces-foreground'>
          {message.senderName}
          <Text className='text-body-xs font-spaces-normal text-spaces-muted'>
            {`  ${time}${message.edited && !message.isDeleted ? ' · edited' : ''}`}
          </Text>
        </Text>
        {message.isDeleted ? (
          <Text className='text-body font-spaces-normal italic text-spaces-muted'>
            This message was deleted.
          </Text>
        ) : (
          <>
            <ActivityMessageBody
              content={message.content}
              senderId={message.senderId}
              numberOfLines={lines}
            />
            {message.attachments.length > 0 ? (
              <View className='mt-1.5'>
                <MessageAttachmentsGrid
                  attachments={message.attachments}
                  conversationId={conversationId}
                />
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
});
