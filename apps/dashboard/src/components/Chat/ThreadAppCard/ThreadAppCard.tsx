import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppIcon } from '../../AppIcon/AppIcon';
import { ReactArtifactDialog } from '../../AIScreen/ReactArtifact/LazyReactArtifactDialog';
import {
  ARTIFACT_APPS_ON,
  ReactArtifactView,
} from '../../AIScreen/ReactArtifact/LazyReactArtifactView';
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
import { isPersonClick, threadAppCardState, threadAppMeta } from './threadAppCard.utils';
import { useLivePreviewRun, type LivePreviewRun } from './livePreviewRuns';

const THREAD_APP_PREVIEW_HEIGHT = 360;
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

interface LivePreviewProps {
  areaRef: RefObject<HTMLDivElement | null>;
  run: LivePreviewRun;
  artifact: ReactArtifactRef;
  title: string;
  icon: string | null;
}

function LivePreview({ areaRef, run, artifact, title, icon }: LivePreviewProps): ReactElement {
  const { live, start, stop } = run;
  const runKey = `${artifact.savedAppId ?? ''}:${artifact.versionId ?? ''}`;
  const [failedRun, setFailedRun] = useState<string | null>(null);
  const failed = failedRun === runKey;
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
      if (health !== 'failed') return;
      setFailedRun(runKey);
      stop();
    },
    [runKey, stop],
  );
  const startFromCover = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!isPersonClick(event)) return;
    setFailedRun(null);
    start();
  };

  return (
    <div
      ref={areaRef}
      className='relative w-full overflow-hidden border-t border-border bg-muted/30'
      style={{ height: THREAD_APP_PREVIEW_HEIGHT }}
      data-testid='thread-app-preview'
      data-live={live ? 'true' : 'false'}
    >
      {live ? (
        <ReactArtifactView
          artifact={artifact}
          hostContext={hostContext}
          surfaceMode='widget'
          onSurfaceHealth={onHealth}
        />
      ) : (
        <button
          type='button'
          onClick={startFromCover}
          aria-label={failed ? `Try running ${title} again` : `Run ${title} here`}
          className='flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center transition-colors hover:bg-foreground/3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          data-track-category='THREAD_APP_CARD'
          data-track-name={failed ? 'RETRY_PREVIEW' : 'START_PREVIEW'}
        >
          <AppIcon name={icon} size={24} className='text-muted-foreground' aria-hidden='true' />
          <span className='text-sm font-medium text-foreground'>
            {failed ? 'This app couldn’t start' : 'Run here'}
          </span>
          <span className='text-xs text-muted-foreground'>
            {failed ? 'Click to try again' : 'Runs with your access'}
          </span>
        </button>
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
  const previewRef = useRef<HTMLDivElement>(null);
  const run = useLivePreviewRun(attachmentId, previewRef);
  const livePreviews = useLiveAppPreviews();
  const showPreview = ARTIFACT_APPS_ON && livePreviews && artifact !== null;
  const stopRun = run.stop;
  useEffect(() => {
    if (!showPreview) stopRun();
  }, [showPreview, stopRun]);
  const stopButton = run.live && (
    <button
      type='button'
      onClick={run.stop}
      className={CARD_SECONDARY_BUTTON}
      data-track-category='THREAD_APP_CARD'
      data-track-name='STOP_PREVIEW'
    >
      Stop
    </button>
  );

  return (
    <CardShell testId='thread-app-card'>
      <CardHeader
        className='px-4 py-2.5'
        icon={<AppIcon name={data?.app.icon ?? null} size={16} aria-hidden='true' />}
        title={title}
        meta={threadAppMeta(link, state)}
      />
      {showPreview && (
        <LivePreview
          areaRef={previewRef}
          run={run}
          artifact={artifact}
          title={title}
          icon={data?.app.icon ?? null}
        />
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
            {stopButton}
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
