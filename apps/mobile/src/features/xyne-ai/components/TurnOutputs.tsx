import { Fragment, type ReactElement } from 'react';
import { Alert } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { AppWindow, ExternalLink, FileText } from 'lucide-react-native';

import { shareOrSaveAttachment } from '@/src/components/attachments-viewer/utils/saveAttachment';
import { ListRow, ListRowDivider, SectionCard } from '@/src/components/ui/settings-list';
import { API_BASE_URL, DASHBOARD_ORIGIN } from '@/src/config';
import { useAuth } from '@/src/contexts/AuthContext';
import type { BriefCitation } from '@/src/features/morning-brief/api/dailyBriefApi';
import { getAuthSessionGeneration } from '@/src/services/authSessionLifecycle';
import { cacheMtlsRemoteFile, discardCachedFile } from '@/src/utils/mtlsDiskCache';

import type { TurnAttachment } from '../api/xyneAIEvents';
import type { AssistantTurn } from '../model/assistantTurn';
import { createdCanvases, openUrlTargets } from '../model/turnOutputs';

const CACHE_ROOT = `${FileSystem.cacheDirectory}attachments/xyne-ai`;

type FileSource = Pick<TurnAttachment, 'filename' | 'mimeType'> &
  Partial<Pick<TurnAttachment, 'id' | 'data'>>;

const cacheKey = ({ id, data, filename }: FileSource): string =>
  id ?? `${filename}-${data?.length}`;

// Stored files are fetched by id; a just-streamed one arrives as base64 and is written once.
async function localUri(attachment: FileSource): Promise<string> {
  const { id, data, filename } = attachment;
  const generation = getAuthSessionGeneration();
  const directory = `${CACHE_ROOT}/${encodeURIComponent(cacheKey(attachment))}`;
  const path = `${directory}/${filename.replace(/[\\/]/g, '_')}`;
  let uri = path;
  if (id) {
    const url = `${API_BASE_URL}/xyne-ai/v2/attachments/${encodeURIComponent(id)}/download`;
    uri = await cacheMtlsRemoteFile({ url, localPath: path });
  } else {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    await FileSystem.writeAsStringAsync(path, data ?? '', {
      encoding: FileSystem.EncodingType.Base64,
    });
  }
  if (getAuthSessionGeneration() !== generation) {
    discardCachedFile(uri);
    throw new Error('Signed out while the file was loading');
  }
  return uri;
}

export const Thumbnail = ({
  attachment,
  size = 36,
  borderRadius = 6,
}: {
  attachment: FileSource;
  size?: number;
  borderRadius?: number;
}): ReactElement | undefined => {
  const { data: uri } = useQuery({
    queryKey: ['xyne-ai', 'attachment', cacheKey(attachment)],
    queryFn: () => localUri(attachment),
    staleTime: Infinity,
  });
  return uri ? (
    <Image
      source={{ uri }}
      style={{ width: size, height: size, borderRadius }}
      contentFit='cover'
    />
  ) : undefined;
};

export const openAttachment = (attachment: FileSource): void => {
  localUri(attachment)
    .then(uri => shareOrSaveAttachment(uri, attachment.filename, attachment.mimeType))
    .catch(() => Alert.alert('Could not open file', 'Please try again.'));
};

const AttachmentRow = ({ attachment }: { attachment: TurnAttachment }): ReactElement => (
  <ListRow
    {...(attachment.mimeType.startsWith('image/')
      ? { leading: <Thumbnail attachment={attachment} /> }
      : { icon: FileText })}
    label={attachment.filename}
    description={attachment.mimeType}
    onPress={(): void => openAttachment(attachment)}
  />
);

/** What the answer produced: generated apps, canvases, pages to open, and files. */
export const TurnOutputs = ({
  turn: { attachments, tools },
  onOpenUrl,
  onOpenCanvas,
}: {
  turn: Pick<AssistantTurn, 'attachments' | 'tools'>;
  onOpenUrl: (url: string) => void;
  onOpenCanvas: (canvas: BriefCitation) => void;
}): ReactElement | null => {
  const { user } = useAuth();
  const rows = [
    ...attachments.flatMap(({ app }) =>
      app
        ? [
            <ListRow
              key={`app-${app.id}`}
              icon={AppWindow}
              label={app.title}
              description='App'
              showChevron
              onPress={(): void =>
                onOpenUrl(`${DASHBOARD_ORIGIN}/${user?.workspaceId}/app/${app.id}`)
              }
            />,
          ]
        : [],
    ),
    ...createdCanvases(tools).map(canvas => (
      <ListRow
        key={`canvas-${canvas.viewAccessId ?? canvas.canvasId}`}
        icon={FileText}
        label={canvas.label ?? 'Canvas'}
        description='Canvas'
        showChevron
        onPress={(): void => onOpenCanvas(canvas)}
      />
    )),
    ...openUrlTargets(tools).map(url => (
      <ListRow
        key={url}
        icon={ExternalLink}
        label={/^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? url}
        description='Open link'
        showChevron
        onPress={(): void => onOpenUrl(url)}
      />
    )),
    ...attachments.flatMap(attachment =>
      attachment.app
        ? []
        : [<AttachmentRow key={attachment.id ?? attachment.filename} attachment={attachment} />],
    ),
  ];

  return rows.length > 0 ? (
    <SectionCard>
      {rows.map((row, index) => (
        <Fragment key={row.key}>
          {index > 0 ? <ListRowDivider /> : null}
          {row}
        </Fragment>
      ))}
    </SectionCard>
  ) : null;
};
