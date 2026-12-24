import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppIcon } from '../../AppIcon/AppIcon';
import { ReactArtifactDialog } from '../../AIScreen/ReactArtifact/LazyReactArtifactDialog';
import { ReactArtifactView } from '../../AIScreen/ReactArtifact/LazyReactArtifactView';
import type { ReactArtifactRef } from '../../AIScreen/ReactArtifact/ReactArtifact.types';
import type { XyneAppContext } from '../../AIScreen/ReactArtifact/artifactData.constants';
import {
  CARD_PRIMARY_BUTTON,
  CARD_SECONDARY_BUTTON,
  CardActions,
  CardFooter,
  CardHeader,
  CardShell,
} from '../../flowUI/nodes/cardPrimitives';
import {
  getArtifactApp,
  restoreArtifactAppVersion,
} from '../../../services/claw/artifactAppsService';
import { ClawApiError } from '../../../services/claw/clawRequest';
import { routeAttachmentOpen, type AttachmentRef } from '../../../machines/attachmentViewerMachine';
import { getAgentItemsOpenMode } from '../../../utils/agentItemsOpenMode';
import { useLiveAppPreviews } from '../../../utils/liveAppPreviews';
import type { ThreadAppLink } from '../../../utils/clawLiveArtifacts';
import { threadAppCardState, threadAppMeta } from './threadAppCard.utils';
import { useLivePreviewSlot } from './livePreviewSlots';

export const THREAD_APP_PREVIEW_HEIGHT = 360;
const LOAD_RETRIES = 1;

const userActed = (): boolean =>
  (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !==
  false;

const savesData = (): boolean =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

export interface ThreadAppCardProps {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  link: ThreadAppLink;
  conversationId?: string;
  channelId?: string;
}

interface PreviewFailure {
  runKey: string;
  whileAway: boolean;
}

interface LivePreviewProps {
  cardId: string;
  artifact: ReactArtifactRef;
  icon: string | null;
}

function LivePreview({ cardId, artifact, icon }: LivePreviewProps): ReactElement {
  const areaRef = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<PreviewFailure | null>(null);
  const runKey = `${artifact.savedAppId ?? ''}:${artifact.versionId ?? ''}`;
  const failed = failure?.runKey === runKey;
  const retryOnReturn = failed && failure.whileAway;
  const live = useLivePreviewSlot(cardId, areaRef, !failed);
  const engagedRef = useRef(false);
  const retry = useCallback((): void => setFailure(null), []);
  useEffect(() => {
    const area = areaRef.current;
    if (!live || !area) return undefined;
    const engage = (): void => {
      if (area.contains(document.activeElement) && userActed()) engagedRef.current = true;
    };
    area.addEventListener('focusin', engage);
    window.addEventListener('blur', engage);
    return (): void => {
      area.removeEventListener('focusin', engage);
      window.removeEventListener('blur', engage);
      engagedRef.current = false;
    };
  }, [live]);
  useEffect(() => {
    if (!retryOnReturn) return undefined;
    const onReturn = (): void => {
      if (!document.hidden) retry();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return (): void => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [retryOnReturn, retry]);
  const hostContext = useMemo(
    (): XyneAppContext => ({
      v: 1,
      surface: 'chat',
      layout: 'panel',
      ...(artifact.savedAppId ? { appId: artifact.savedAppId } : {}),
    }),
    [artifact.savedAppId],
  );
  const onHealth = useCallback(
    (health: 'ready' | 'failed'): void => {
      if (health === 'failed') {
        setFailure({ runKey, whileAway: document.hidden || !document.hasFocus() });
      }
    },
    [runKey],
  );

  return (
    <div
      ref={areaRef}
      className='relative w-full overflow-hidden border-t border-border bg-muted/30'
      style={{ height: THREAD_APP_PREVIEW_HEIGHT }}
      data-testid='thread-app-preview'
      data-live={live && !failed ? 'true' : 'false'}
    >
      {failed ? (
        <div className='flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground'>
          This preview couldn’t start.
          <button
            type='button'
            className={CARD_SECONDARY_BUTTON}
            onClick={retry}
            data-track-category='THREAD_APP_CARD'
            data-track-name='RETRY_PREVIEW'
          >
            Try again
          </button>
        </div>
      ) : live ? (
        <ReactArtifactView
          artifact={artifact}
          hostContext={hostContext}
          surfaceMode='widget'
          onSurfaceHealth={onHealth}
          actionGateRef={engagedRef}
        />
      ) : (
        <div className='flex h-full items-center justify-center' aria-hidden='true'>
          <AppIcon name={icon} size={24} className='text-muted-foreground' />
        </div>
      )}
    </div>
  );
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
  const livePreviews = useLiveAppPreviews();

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
  const showPreview = livePreviews && artifact !== null && !savesData();

  return (
    <CardShell testId='thread-app-card'>
      <CardHeader
        className='px-4 py-2.5'
        icon={<AppIcon name={data?.app.icon ?? null} size={16} aria-hidden='true' />}
        title={title}
        meta={threadAppMeta(link, state)}
      />
      {showPreview && (
        <LivePreview cardId={attachmentId} artifact={artifact} icon={data?.app.icon ?? null} />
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
      {dialogOpen && artifact && <ReactArtifactDialog artifact={artifact} onClose={closeDialog} />}
    </CardShell>
  );
}
