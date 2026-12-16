import { memo, useCallback, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { MONO_FONT } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import {
  PriorityBars,
  StatusGlyph,
} from '@/src/features/conversation/components/cards/ticket-card';
import {
  ticketPriorityMark,
  ticketStatusGlyph,
} from '@/src/features/conversation/model/ticket-card';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { formatSearchResultTimestamp } from '@/src/features/global-search/utils/format-search-timestamp';
import type { DisplaySearchResult } from '@/src/types/search';
import { TicketGlyph } from '@/src/ui/icons';

import { useMessageLabels, type MessageLabels } from '../hooks/use-message-labels';
import { statusLabel, TICKET_STATUSES, type TicketStatus } from '../filters';
import { LINE_DATE, LineDetail, SEARCH_LINE, SearchLine } from './search-line';
import { ServerResults, type ResultsWording } from './server-results';

const TILE_SIZE = SEARCH_LINE.picture;

const WORDING: ResultsWording = {
  idleTitle: 'Search tickets',
  idleBody: 'Type to find tickets by their title, number or description.',
  noneTitle: 'No tickets',
};

/** Markup out of a ticket's text: Vespa tags its matches. */
function plain(text: string | undefined): string {
  return (text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStatus(value: string): value is TicketStatus {
  return TICKET_STATUSES.some(option => option.value === value);
}

type TicketResultsProps = {
  results: SearchResults;
  query: string;
  contentTop: number;
  onOpen: (result: DisplaySearchResult) => void;
};

/**
 * Tickets found by the server: the title and when it was raised, its channel,
 * then how far it has got, its number, who raised it and how urgent it is. A
 * tap opens the ticket.
 */
export function TicketResults({
  results,
  query,
  contentTop,
  onOpen,
}: TicketResultsProps): ReactElement {
  const labels = useMessageLabels();
  const renderRow = useCallback(
    (result: DisplaySearchResult): ReactElement => (
      <TicketRow result={result} labels={labels} onOpen={onOpen} />
    ),
    [labels, onOpen],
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

const TicketRow = memo(function TicketRow({
  result,
  labels,
  onOpen,
}: {
  result: DisplaySearchResult;
  labels: MessageLabels;
  onOpen: (result: DisplaySearchResult) => void;
}): ReactElement {
  const surface = useCSSVariable(cssVar('surface')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const context = result.searchContext;
  const status = (context?.ticketStatus ?? '').toUpperCase();
  const priority = ticketPriorityMark(context?.priority);
  const channel = result.metadata.channelName;
  const when = formatSearchResultTimestamp({
    createdAtTimestamp: context?.createdAtTimestamp,
    metadataTimestamp: result.metadata.timestamp,
    dateOnly: true,
  });
  // The lean summary has who raised it, not their name.
  const creator = context?.createdBy
    ? labels.sender(context.createdBy, context.creatorName || 'Someone')
    : null;
  const facts = [isStatus(status) ? statusLabel(status) : null, creator].filter(Boolean);

  return (
    <SearchLine
      picture={
        <View style={[styles.tile, { backgroundColor: surface }]}>
          <TicketGlyph size={24} color={foreground} />
        </View>
      }
      title={plain(result.title) || 'Untitled ticket'}
      {...(when ? { titleAside: <Text className={LINE_DATE}>{when}</Text> } : {})}
      onPress={() => onOpen(result)}
    >
      {channel ? <LineDetail>{`#${plain(channel)}`}</LineDetail> : null}
      <View className='mt-1 flex-row items-center' style={styles.facts}>
        <StatusGlyph glyph={ticketStatusGlyph(status)} />
        {context?.xyneId ? (
          <Text numberOfLines={1} className='text-[13px] text-spaces-subtle' style={styles.number}>
            {plain(context.xyneId)}
          </Text>
        ) : null}
        <Text numberOfLines={1} className='shrink text-[14px] text-spaces-muted'>
          {facts.join(' · ')}
        </Text>
        {priority ? (
          <View className='ml-auto'>
            <PriorityBars priority={priority} />
          </View>
        ) : null}
      </View>
    </SearchLine>
  );
});

const styles = StyleSheet.create({
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: TILE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  facts: { columnGap: 6 },
  number: { fontFamily: MONO_FONT },
});
