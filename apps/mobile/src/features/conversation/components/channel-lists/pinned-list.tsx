import { useRouter } from 'expo-router';
import { memo, useMemo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useGetChannelUserStatus } from '@/src/hooks/useChannels';
import { useUser } from '@/src/hooks/useUsers';
import { decodeHtmlEntities, stripHtmlTags } from '@/src/utils/htmlText';
import { queries } from '@/src/zero/queries';

import { clockLabel, dayMonthYearOf } from '../../model/message-time';
import { PersonFace } from '../person-face';
import { LIST_LINE_LEADING, LIST_LINE_TEXT_INSET, ListLine, ListLineDetail } from './list-line';
import { ListEmpty } from './list-empty';
import { groupByMonth, MonthSections } from './month-sections';
import type { ListPageProps } from './use-page-limit';
import { previewableMessage } from '@/src/utils/undecryptableMessage';

const FACE = 44;

type PinnedLine = {
  conversationId: string;
  authorId: string;
  createdAt: number;
  text: string;
  attachmentCount: number;
};

/** Message HTML as one line of plain text. */
function plainText(html: string): string {
  return decodeHtmlEntities(stripHtmlTags(html)).replace(/\s+/g, ' ').trim();
}

/**
 * The pinned messages, newest first, each its author, its
 * date and the start of what it says. A tap opens its thread.
 */
export function PinnedList({ channelId }: ListPageProps): ReactElement {
  const isMember = !!useGetChannelUserStatus(channelId);
  const [pinned] = useCachedQuery(queries.getPinnedMessegesV2({ channelId, isMember }));

  const lines = useMemo(
    (): PinnedLine[] =>
      (pinned ?? [])
        .map(conversation => ({
          conversationId: conversation.conversationId,
          authorId:
            conversation.initialMessage?.senderId ?? conversation.participants?.[0]?.userId ?? '',
          createdAt: conversation.createdAt,
          text: plainText(previewableMessage(conversation.initialMessage?.content)),
          attachmentCount: conversation.initialMessage?.attachments?.length ?? 0,
        }))
        .sort((a, b) => b.createdAt - a.createdAt),
    [pinned],
  );

  const sections = useMemo(() => groupByMonth(lines, line => line.createdAt), [lines]);

  if (lines.length === 0) {
    return (
      <ListEmpty
        illustration='pinned'
        title='No pinned messages yet'
        body='Pin important messages to find them quickly.'
      />
    );
  }

  return (
    <MonthSections
      sections={sections}
      dividerInset={LIST_LINE_TEXT_INSET}
      renderItem={line => (
        <PinnedMessageLine key={line.conversationId} channelId={channelId} line={line} />
      )}
    />
  );
}

const PinnedMessageLine = memo(function PinnedMessageLine({
  channelId,
  line,
}: {
  channelId: string;
  line: PinnedLine;
}): ReactElement {
  const router = useRouter();
  const author = useUser(line.authorId);
  const name = author?.displayName || author?.name || 'Someone';
  const text =
    line.text ||
    (line.attachmentCount > 0
      ? `${line.attachmentCount} ${line.attachmentCount === 1 ? 'attachment' : 'attachments'}`
      : 'Message');

  const when = new Date(line.createdAt);
  return (
    <ListLine
      leading={
        <View style={styles.face}>
          <PersonFace userId={line.authorId} size={FACE} radius={FACE / 2} />
        </View>
      }
      title={name}
      strong
      alignTop
      onPress={() =>
        router.push({
          pathname: '/(protected)/chat/[channelId]/[threadId]',
          params: { channelId, threadId: line.conversationId },
        })
      }
    >
      <Text numberOfLines={2} className='text-body font-spaces-normal text-spaces-foreground'>
        {text}
      </Text>
      <ListLineDetail>
        {dayMonthYearOf(when, new Date())} at {clockLabel(when)}
      </ListLineDetail>
    </ListLine>
  );
});

const styles = StyleSheet.create({
  face: {
    width: LIST_LINE_LEADING,
    height: LIST_LINE_LEADING,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
