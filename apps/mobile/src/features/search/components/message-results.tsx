import { memo, useCallback, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { formatSearchResultTimestamp } from '@/src/features/global-search/utils/format-search-timestamp';
import type { DisplaySearchResult } from '@/src/types/search';
import { HashGlyph } from '@/src/ui/icons';

import { useMessageLabels, type MessageLabels } from '../hooks/use-message-labels';
import { LINE_DATE, LINE_TEXT, SEARCH_LINE, SearchLine } from './search-line';
import { Highlighted, ServerResults, type ResultsWording } from './server-results';

const FACE_SIZE = SEARCH_LINE.picture;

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
      estimatedItemSize={SEARCH_LINE.minHeight}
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
    <SearchLine
      picture={
        context?.senderId ? (
          <PersonFace userId={context.senderId} size={FACE_SIZE} radius={FACE_SIZE / 2} />
        ) : (
          <View style={[styles.tile, { backgroundColor: surface }]}>
            <HashGlyph size={ICON_SIZE.lg} color={foreground} />
          </View>
        )
      }
      title={sender}
      titleDetail={location}
      {...(when ? { titleAside: <Text className={LINE_DATE}>{when}</Text> } : {})}
      onPress={() => onOpen(result)}
    >
      <Highlighted
        text={result.context || result.subtitle}
        query={query}
        lines={2}
        className={LINE_TEXT}
      />
    </SearchLine>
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
