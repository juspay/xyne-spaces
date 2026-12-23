import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppIcon } from '../../AppIcon/AppIcon';
import { ReactArtifactDialog } from '../../AIScreen/ReactArtifact/ReactArtifactDialog';
import { ArtifactCaptureFrame } from '../../AIScreen/ReactArtifact/LazyArtifactCaptureFrame';
import type { ReactArtifactRef } from '../../AIScreen/ReactArtifact/ReactArtifact.types';
import {
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
  CardActions,
  CardFooter,
  CardHeader,
  CardShell,
} from '../../flowUI/nodes/cardPrimitives';
import {
  artifactAppPictureUrl,
  getArtifactApp,
  restoreArtifactAppVersion,
  uploadArtifactAppPicture,
} from '../../../services/claw/artifactAppsService';
import { ClawApiError } from '../../../services/claw/clawRequest';
import { routeAttachmentOpen, type AttachmentRef } from '../../../machines/attachmentViewerMachine';
import { getAgentItemsOpenMode } from '../../../utils/agentItemsOpenMode';
import type { ThreadAppLink } from '../../../utils/clawLiveArtifacts';
import { threadAppCardState, threadAppMeta } from './threadAppCard.utils';
import {
  captureKeyOf,
  finishThreadAppCapture,
  requestThreadAppCapture,
  useThreadAppCaptureTurn,
  withdrawThreadAppCapture,
} from './threadAppCapture';

export const THREAD_APP_PICTURE_HEIGHT = 280;
const LOAD_RETRIES = 1;

export interface ThreadAppCardProps {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  link: ThreadAppLink;
  conversationId?: string;
  channelId?: string;
}

export function ThreadAppCard({
  attachmentId,
  fileName,
  mimeType,
  fileSize,
  link,
  conversationId,
  channelId,
}: ThreadAppCardProps): ReactElement {
  const { appId, versionId } = link;
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pictureFailed, setPictureFailed] = useState(false);
  const captureKey = captureKeyOf(appId, versionId);
  const capturing = useThreadAppCaptureTurn(attachmentId);

  const { data, error, refetch } = useQuery({
    queryKey: ['artifact-app', appId],
    queryFn: () => getArtifactApp(appId),
    staleTime: 30_000,
    retry: (failures, failure) =>
      !(failure instanceof ClawApiError && [403, 404].includes(failure.status)) &&
      failures < LOAD_RETRIES,
  });

  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!data?.app.isOwner || data.versions.some(version => version.id === versionId)) return;
    if (refreshedFor.current === versionId) return;
    refreshedFor.current = versionId;
    void queryClient.invalidateQueries({ queryKey: ['artifact-app', appId] });
  }, [data, versionId, appId, queryClient]);

  const state = threadAppCardState(link, data, error);
  const title = data?.app.title ?? link.title ?? 'App';
  const needsCapture = state.kind === 'ready' && state.needsCapture;
  const pictureVersionId = state.kind === 'ready' ? state.pictureVersionId : null;

  useEffect(() => {
    if (needsCapture) requestThreadAppCapture(attachmentId, captureKey);
    else withdrawThreadAppCapture(attachmentId);
  }, [needsCapture, attachmentId, captureKey]);
  useEffect(() => (): void => withdrawThreadAppCapture(attachmentId), [attachmentId]);
  useEffect(() => setPictureFailed(false), [pictureVersionId]);

  const onCaptured = useCallback(
    async (picture: Blob | null): Promise<void> => {
      finishThreadAppCapture(captureKey);
      if (!picture) return;
      try {
        await uploadArtifactAppPicture(appId, versionId, picture);
      } catch {
        setPictureFailed(true);
      } finally {
        void queryClient.invalidateQueries({ queryKey: ['artifact-app', appId] });
      }
    },
    [appId, versionId, captureKey, queryClient],
  );
  const handleCaptured = useCallback(
    (picture: Blob | null): void => void onCaptured(picture),
    [onCaptured],
  );

  const manifest = state.kind === 'ready' ? state.manifest : null;
  const openVersionId = state.kind === 'ready' ? state.openVersionId : undefined;
  const artifact = useMemo(
    (): ReactArtifactRef | null =>
      manifest
        ? {
            attachmentId: '',
            manifest,
            savedAppId: appId,
            ...(openVersionId ? { versionId: openVersionId } : {}),
          }
        : null,
    [manifest, openVersionId, appId],
  );

  const accept = useMutation({
    mutationFn: () => restoreArtifactAppVersion(appId, versionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['artifact-app', appId] });
      void queryClient.invalidateQueries({ queryKey: ['artifact-apps'] });
    },
  });

  const open = useCallback((): void => {
    const ref: AttachmentRef = {
      attachmentId,
      fileName,
      fileUrl: `/attachments/${attachmentId}/download`,
      mimeType,
      fileSize,
      sharedByAgent: true,
      liveArtifact: { kind: 'REACT_APP', refId: appId },
      ...(conversationId && { conversationId }),
      ...(channelId && { channelId }),
    };
    if (getAgentItemsOpenMode() === 'side-panel' && routeAttachmentOpen([ref], 0)) return;
    setDialogOpen(true);
  }, [attachmentId, fileName, mimeType, fileSize, appId, conversationId, channelId]);

  const closeDialog = useCallback((): void => setDialogOpen(false), []);
  const showPicture = pictureVersionId !== null && !pictureFailed;

  return (
    <CardShell testId='thread-app-card'>
      <CardHeader
        className='px-4 py-2.5'
        icon={<AppIcon name={data?.app.icon ?? null} size={16} aria-hidden='true' />}
        title={title}
        meta={threadAppMeta(link, state)}
      />
      {showPicture && (
        <button
          type='button'
          onClick={open}
          aria-label={`Open ${title}`}
          className='block w-full border-t border-border bg-muted/30'
          data-track-category='THREAD_APP_CARD'
          data-track-name='OPEN_APP_PICTURE'
        >
          <img
            src={artifactAppPictureUrl(appId, pictureVersionId)}
            alt=''
            loading='lazy'
            onError={() => setPictureFailed(true)}
            className='block w-full object-cover object-top'
            style={{ height: THREAD_APP_PICTURE_HEIGHT }}
          />
        </button>
      )}
      {state.kind === 'locked' && (
        <CardFooter>
          <span className='min-w-0 truncate text-xs text-muted-foreground'>
            Only the owner can open this until it’s published
          </span>
        </CardFooter>
      )}
      {state.kind === 'failed' && (
        <CardFooter>
          <span className='min-w-0 truncate text-xs text-muted-foreground'>
            Couldn’t load this app.
          </span>
          <CardActions>
            <button
              type='button'
              onClick={() => void refetch()}
              className={CARD_SECONDARY_BUTTON}
              data-track-category='THREAD_APP_CARD'
              data-track-name='RETRY_LOAD'
            >
              Try again
            </button>
          </CardActions>
        </CardFooter>
      )}
      {state.kind === 'ready' && (
        <CardFooter>
          {state.waiting && (
            <span className='min-w-0 truncate text-xs text-muted-foreground'>
              {accept.isError ? 'Couldn’t accept this version.' : 'Waiting for you to accept'}
            </span>
          )}
          <CardActions>
            {state.waiting ? (
              <>
                <button
                  type='button'
                  onClick={open}
                  className={CARD_SECONDARY_BUTTON}
                  data-track-category='THREAD_APP_CARD'
                  data-track-name='VIEW_PENDING'
                >
                  View
                </button>
                <button
                  type='button'
                  onClick={() => accept.mutate()}
                  disabled={accept.isPending}
                  className={CARD_PRIMARY_BUTTON}
                  data-track-category='THREAD_APP_CARD'
                  data-track-name='ACCEPT_PENDING'
                >
                  Accept
                </button>
              </>
            ) : (
              <button
                type='button'
                onClick={open}
                className={CARD_PRIMARY_BUTTON}
                data-track-category='THREAD_APP_CARD'
                data-track-name='OPEN_APP'
              >
                Open
              </button>
            )}
          </CardActions>
        </CardFooter>
      )}
      {capturing && needsCapture && (
        <ArtifactCaptureFrame appId={appId} versionId={versionId} onDone={handleCaptured} />
      )}
      {dialogOpen && artifact && <ReactArtifactDialog artifact={artifact} onClose={closeDialog} />}
    </CardShell>
  );
}
