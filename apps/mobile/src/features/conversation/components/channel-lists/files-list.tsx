import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { Play } from 'lucide-react-native';
import { memo, useCallback, useMemo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { openAttachmentsViewer } from '@/src/components/attachments-viewer/utils/openAttachmentsViewer';
import {
  ICON_SIZE,
  OPACITY,
  RADIUS,
  black,
  cssVar,
  tileGradient,
  white,
} from '@/src/design-system';
import { withAlpha } from '@/src/utils/color';
import { useMtlsImage } from '@/src/hooks/useMtlsImage';
import { useMtlsThumbnail } from '@/src/hooks/useMtlsThumbnail';
import { useQuery } from '@/src/hooks/useQuery';
import type { AttachmentsViewerItem } from '@/src/machines/attachmentsMachine';
import { queries } from '@/src/zero/queries';

import { clockLabel, dayMonthYearOf } from '../../model/message-time';
import { ChannelInfoGroup } from '../channel-info/channel-info-group';
import { LIST_LINE_LEADING, LIST_LINE_TEXT_INSET, ListLine, ListLineDetail } from './list-line';
import { ListEmpty } from './list-empty';
import { usePageLimit, type ListPageProps } from './use-page-limit';
import { FileGlyph } from '@/src/ui/icons';

const BATCH = 30;

type Attachment = {
  id: string;
  mimetype: string;
  originalFilename?: string | null;
  size?: number | null;
  isDeleted?: boolean | null;
  createdAt?: number | null;
};

function sizeOf(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let unit = 0;
  let value = bytes;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`;
}

/**
 * What was shared in the conversation, newest first, as on the
 * files screen — a picture or video shows its thumbnail. A tap opens the
 * viewer on it, with the others either side.
 */
export function FilesList({ channelId, endToken }: ListPageProps): ReactElement {
  const router = useRouter();
  const limit = usePageLimit(BATCH, endToken);
  const [response] = useQuery(
    queries.getConversationAttachementsV2({
      channelId,
      limit,
      start: null,
      direction: 'forward',
    }),
    { enabled: !!channelId },
  );
  const files = useMemo(
    () => ((response ?? []) as Attachment[]).filter(file => !file.isDeleted),
    [response],
  );
  const viewerItems = useMemo<AttachmentsViewerItem[]>(
    () =>
      files.map(file => ({
        id: file.id,
        mimetype: file.mimetype,
        originalFilename: file.originalFilename ?? undefined,
        size: file.size ?? undefined,
      })),
    [files],
  );
  const open = useCallback(
    (id: string) => {
      const index = viewerItems.findIndex(item => item.id === id);
      if (index < 0) return;
      openAttachmentsViewer(router, {
        attachments: viewerItems,
        initialIndex: index,
        source: { kind: 'other', id: channelId },
      });
    },
    [channelId, router, viewerItems],
  );

  if (files.length === 0) {
    return (
      <ListEmpty
        icon={FileGlyph}
        title='No files yet'
        body='Pictures, videos and files shared here will appear here.'
      />
    );
  }

  return (
    <ChannelInfoGroup dividerInset={LIST_LINE_TEXT_INSET}>
      {files.map(file => (
        <FileLine key={file.id} file={file} onOpen={open} />
      ))}
    </ChannelInfoGroup>
  );
}

const FileLine = memo(function FileLine({
  file,
  onOpen,
}: {
  file: Attachment;
  onOpen: (id: string) => void;
}): ReactElement {
  const kind = file.mimetype?.startsWith('image/')
    ? 'image'
    : file.mimetype?.startsWith('video/')
      ? 'video'
      : 'file';
  const name = file.originalFilename || 'Untitled';
  const when = file.createdAt ? new Date(file.createdAt) : null;
  const detail = [
    sizeOf(file.size),
    when ? `${dayMonthYearOf(when, new Date())} at ${clockLabel(when)}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <ListLine
      leading={
        kind === 'image' ? (
          <ImageThumb file={file} />
        ) : kind === 'video' ? (
          <VideoThumb file={file} />
        ) : (
          <TypeTile file={file} />
        )
      }
      title={name}
      onPress={() => onOpen(file.id)}
    >
      <ListLineDetail>{detail}</ListLineDetail>
    </ListLine>
  );
});

/** The file's extension, lower case, as its tile shows it: "pdf", "zip", "file" for none. */
function extensionOf(file: Attachment): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(file.originalFilename ?? '');
  if (match?.[1]) return match[1].toLowerCase();
  const subtype = file.mimetype?.split('/')[1]?.split(/[.+-]/)[0];
  return subtype && subtype.length <= 5 ? subtype.toLowerCase() : 'file';
}

/**
 * A colour per kind of file, so a list of them can be told apart at a glance:
 * the deeper stop of a tile gradient, as a solid tile takes it.
 */
function tileColourOf(extension: string): string {
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'pdf', 'svg'].includes(extension)) {
    return tileGradient.red[1];
  }
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'xls', 'xlsx', 'csv', 'numbers'].includes(extension)) {
    return tileGradient.green[1];
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'ppt', 'pptx', 'key'].includes(extension)) {
    return tileGradient.orange[1];
  }
  if (['mp3', 'm4a', 'wav', 'ogg', 'aac', 'flac'].includes(extension)) {
    return tileGradient.purple[1];
  }
  return tileGradient.blue[1];
}

/** A file with no picture: a coloured tile with a folded corner, named by its extension. */
function TypeTile({ file }: { file: Attachment }): ReactElement {
  const extension = extensionOf(file);
  // The corner folded away shows the card behind it.
  const card = useCSSVariable(cssVar('background')) as string;
  return (
    <View style={[styles.typeTile, { backgroundColor: tileColourOf(extension) }]}>
      <View style={[styles.fold, { borderTopColor: card }]} />
      <Text numberOfLines={1} className='text-body-xs font-spaces-semibold text-white'>
        {extension}
      </Text>
    </View>
  );
}

function Picture({ uri, id }: { uri: string; id: string }): ReactElement {
  return (
    <Image
      source={{ uri }}
      style={styles.thumb}
      cachePolicy='memory-disk'
      recyclingKey={id}
      contentFit='cover'
    />
  );
}

function ImageThumb({ file }: { file: Attachment }): ReactElement {
  const { uri } = useMtlsImage(file.id);
  return uri ? <Picture uri={uri} id={file.id} /> : <TypeTile file={file} />;
}

function VideoThumb({ file }: { file: Attachment }): ReactElement {
  const { uri } = useMtlsThumbnail(file.id);
  const backdrop = useCSSVariable(cssVar('backdrop')) as string | undefined;
  if (!uri) return <TypeTile file={file} />;
  return (
    <View>
      <Picture uri={uri} id={file.id} />
      <View className='absolute inset-0 items-center justify-center'>
        <View
          className='size-6 items-center justify-center rounded-full'
          style={{ backgroundColor: withAlpha(backdrop, OPACITY['scrim-strong']) }}
        >
          <Play size={ICON_SIZE.xs} color={white[100]} fill={white[100]} />
        </View>
      </View>
    </View>
  );
}

const FOLD = 12;

const styles = StyleSheet.create({
  thumb: { width: LIST_LINE_LEADING, height: LIST_LINE_LEADING, borderRadius: RADIUS.md },
  typeTile: {
    width: LIST_LINE_LEADING,
    height: LIST_LINE_LEADING,
    borderRadius: RADIUS.md,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    padding: 6,
  },
  // The folded corner: the card showing through the tile's top right, over a shaded underside.
  fold: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 0,
    height: 0,
    borderTopWidth: FOLD,
    borderLeftWidth: FOLD,
    borderLeftColor: black[12],
  },
});
