import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { resolveAttachmentMimeType } from '@/src/components/attachments-viewer/utils/file-viewer';
import { openAttachmentsViewer } from '@/src/components/attachments-viewer/utils/openAttachmentsViewer';
import { formatFileSize } from '@/src/components/chat/message/message-attachments.utils';
import { cssVar } from '@/src/design-system';
import {
  ListLine,
  ListLineDetail,
} from '@/src/features/conversation/components/channel-lists/list-line';
import type { SearchResults } from '@/src/features/global-search/hooks/use-search-results';
import { formatSearchResultTimestamp } from '@/src/features/global-search/utils/format-search-timestamp';
import type { AttachmentsViewerItem } from '@/src/machines/attachmentsMachine';
import type { DisplaySearchResult } from '@/src/types/search';
import { FileGlyph } from '@/src/ui/icons';

import { useMessageLabels, type MessageLabels } from '../hooks/use-message-labels';
import { Highlighted, ServerResults, type ResultsWording } from './server-results';

const TILE_SIZE = 40;

const WORDING: ResultsWording = {
  idleTitle: 'Search files',
  idleBody: 'Type to find documents shared in the channels and chats you are in.',
  noneTitle: 'No files',
};

/** Vespa marks matches with <hi> tags; the rows mark them their own way. */
function plain(text: string | undefined): string {
  return (text ?? '').replace(/<\/?hi>/g, '');
}

/** The attachment a hit is, as the viewer opens it. */
function viewerItem(result: DisplaySearchResult): AttachmentsViewerItem {
  const context = result.searchContext;
  const name = plain(context?.fileName || result.title);
  return {
    id: context?.attachmentId || result.id,
    // Search's lean summary carries no type, so the name's extension decides.
    mimetype: resolveAttachmentMimeType(context?.mimeType, name),
    originalFilename: name,
    size: context?.fileSize,
  };
}

type FileResultsProps = {
  results: SearchResults;
  query: string;
  contentTop: number;
};

/**
 * Files found by the server: the name, who shared it and how big, and when;
 * and, when the match is inside the file, the words around it. A tap opens
 * the attachment viewer on it, with the other hits beside it to swipe to.
 */
export function FileResults({ results, query, contentTop }: FileResultsProps): ReactElement {
  const router = useRouter();
  const labels = useMessageLabels();
  const { data } = results;
  const items = useMemo(() => data.map(viewerItem), [data]);

  const open = useCallback(
    (result: DisplaySearchResult): void => {
      const index = data.indexOf(result);
      if (index < 0) return;
      openAttachmentsViewer(router, {
        attachments: items,
        initialIndex: index,
        source: { kind: 'search', id: result.id },
      });
    },
    [data, items, router],
  );

  const renderRow = useCallback(
    (result: DisplaySearchResult): ReactElement => (
      <FileRow result={result} query={query} labels={labels} onOpen={open} />
    ),
    [labels, open, query],
  );

  return (
    <ServerResults
      results={results}
      query={query}
      contentTop={contentTop}
      wording={WORDING}
      estimatedItemSize={80}
      renderRow={renderRow}
    />
  );
}

const FileRow = memo(function FileRow({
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
  const name = plain(context?.fileName || result.title);
  // Files name who shared them by the owner's id, sent as `avatar`.
  const ownerId = context?.senderId ?? result.avatar;
  const sender = ownerId ? labels.sender(ownerId, context?.senderName ?? '') : '';
  const size = context?.fileSize ? formatFileSize(context.fileSize) : '';
  const when = formatSearchResultTimestamp({
    createdAtTimestamp: context?.createdAtTimestamp,
    metadataTimestamp: result.metadata.timestamp,
  });
  // The file's own words, when the match is inside it. Without a matching
  // chunk the server sends the name or its own "File uploaded in …" line.
  const body = plain(result.context);
  const excerpt = body && body !== name && body !== plain(result.subtitle) ? body : '';

  return (
    <ListLine
      alignTop={excerpt !== ''}
      leading={
        <View style={[styles.tile, { backgroundColor: surface }]}>
          <FileGlyph size={20} color={foreground} />
        </View>
      }
      title={name}
      {...(when
        ? { titleAside: <Text className='text-[13px] text-spaces-subtle'>{when}</Text> }
        : {})}
      onPress={() => onOpen(result)}
    >
      {sender || size ? (
        <ListLineDetail>{[sender, size].filter(Boolean).join(' · ')}</ListLineDetail>
      ) : null}
      {excerpt ? (
        <Highlighted
          text={excerpt}
          query={query}
          lines={2}
          className='mt-0.5 text-[14px] leading-5 text-spaces-muted'
        />
      ) : null}
    </ListLine>
  );
});

const styles = StyleSheet.create({
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
