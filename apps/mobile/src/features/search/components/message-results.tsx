import { memo, useCallback, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListLine } from '@/src/features/conversation/components/channel-lists/list-line';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { formatSearchResultTimestamp } from '@/src/features/global-search/utils/format-search-timestamp';
import type { DisplaySearchResult } from '@/src/types/search';
import { HashGlyph } from '@/src/ui/icons';

import { useMessageLabels, type MessageLabels } from '../hooks/use-message-labels';
import { Highlighted, ServerResults, type ResultsWording } from './server-results';

const FACE_SIZE = 40;
/** 5 under the usual 12: the text sits closer to the face. */
const FACE_GAP = 7;

const WORDING: ResultsWording = {
  idleTitle: 'Search messages',
  idleBody: 'Type to find messages in the channels and chats you are in.',
  noneTitle: 'No messages',
};

type MessageResultsProps = {
  results: SearchResults;
  query: string;
  contentTop: number;
  onOpen: (result: DisplaySearchResult) => void;
};

/** Messages found by the server: who said it, where and when, and the words that matched. */
export function MessageResults({
  results,
  query,
  contentTop,
  onOpen,
}: MessageResultsProps): ReactElement {
  const labels = useMessageLabels();
  const renderRow = useCallback(
    (result: DisplaySearchResult): ReactElement => (
      <MessageRow result={result} query={query} labels={labels} onOpen={onOpen} />
    ),
    [labels, onOpen, query],
  );
  return (
    <ServerResults
      results={results}
      query={query}
      contentTop={contentTop}
      wording={WORDING}
      estimatedItemSize={88}
      renderRow={renderRow}
    />
  );
}

const MessageRow = memo(function MessageRow({
  result,
  query,
  labels,
  onOpen,
}: {
  result: DisplaySearchResult;
  query: string;
  labels: MessageLabels;
  onOpen: (result: DisplaySearchResult) => void;
}): ReactElement {
  const surface = useCSSVariable(cssVar('surface')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const context = result.searchContext;
  const sender = labels.sender(context?.senderId, context?.senderName || result.title);
  const location = labels.location({
    channelId: context?.channelId,
    replyCount: context?.replyCount,
    senderId: context?.senderId,
  });
  const when = formatSearchResultTimestamp({
    createdAtTimestamp: context?.createdAtTimestamp,
    metadataTimestamp: result.metadata.timestamp,
    dateOnly: true,
  });

  return (
    <ListLine
      alignTop
      leadingGap={FACE_GAP}
      leading={
        context?.senderId ? (
          <PersonFace userId={context.senderId} size={FACE_SIZE} radius={FACE_SIZE / 2} />
        ) : (
          <View style={[styles.tile, { backgroundColor: surface }]}>
            <HashGlyph size={20} color={foreground} />
          </View>
        )
      }
      title={sender}
      titleDetail={location}
      {...(when
        ? { titleAside: <Text className='text-[12px] text-spaces-subtle'>{when}</Text> }
        : {})}
      onPress={() => onOpen(result)}
    >
      <Highlighted
        text={result.context || result.subtitle}
        query={query}
        lines={2}
        className='mt-0.5 text-[14px] leading-5 text-spaces-muted'
      />
    </ListLine>
  );
});

const styles = StyleSheet.create({
  tile: {
    width: FACE_SIZE,
    height: FACE_SIZE,
    borderRadius: FACE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
