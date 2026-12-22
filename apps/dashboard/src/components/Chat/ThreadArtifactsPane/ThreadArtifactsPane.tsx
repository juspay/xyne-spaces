import {
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type LazyExoticComponent,
  type ReactElement,
} from 'react';
import type {
  PanelCardRequest,
  PanelFileRequest,
  PanelLinkRequest,
  PanelOpenRequest,
} from '../../SharedWorkspacePanel/SharedWorkspacePanel.types';
import type { SharedWorkspacePanel as SharedWorkspacePanelComponent } from '../../SharedWorkspacePanel/SharedWorkspacePanel';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { useShortcut } from '../../../shortcuts';
import {
  consumeNewThreadArtifacts,
  consumeThreadCard,
  consumeThreadFile,
  consumeThreadLink,
  consumeThreadPanelCommands,
  useThreadArtifactsPane,
} from '../../../hooks/useThreadArtifactsPane';
import type { ThreadArtifactsPaneProps } from './ThreadArtifactsPane.types';
import { PanelBoundary } from '../../SharedWorkspacePanel/PanelBoundary/PanelBoundary';
import { isFocusInOverlay } from '../../../utils/artifactOpenMode';

const loadSharedWorkspacePanel = (): LazyExoticComponent<typeof SharedWorkspacePanelComponent> =>
  lazy(() =>
    import('../../SharedWorkspacePanel/SharedWorkspacePanel').then(module => ({
      default: module.SharedWorkspacePanel,
    })),
  );

const SharedWorkspacePanel = loadSharedWorkspacePanel();

const ThreadArtifactsPane = ({
  paneKey,
  conversationId,
  channelId = null,
  onCollapse,
  closeOnEscape = false,
}: ThreadArtifactsPaneProps): ReactElement => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const Panel = useMemo(
    () => (loadAttempt === 0 ? SharedWorkspacePanel : loadSharedWorkspacePanel()),
    [loadAttempt],
  );
  const retryPanelLoad = useCallback((): void => setLoadAttempt(attempt => attempt + 1), []);
  const { newArtifacts, newLink, newFile, newCard, panelCommands } =
    useThreadArtifactsPane(paneKey);
  const openRequests = useMemo<readonly PanelOpenRequest[]>(
    () => newArtifacts.map(pending => ({ seq: pending.seq, artifactId: pending.id })),
    [newArtifacts],
  );
  const handleOpenRequestsHandled = useCallback(
    (throughSeq: number): void => consumeNewThreadArtifacts(paneKey, throughSeq),
    [paneKey],
  );
  const linkRequest = useMemo<PanelLinkRequest | null>(
    () => (newLink ? { seq: newLink.seq, url: newLink.url } : null),
    [newLink],
  );
  const fileRequest = useMemo<PanelFileRequest | null>(
    () => (newFile ? { seq: newFile.seq, file: newFile.file } : null),
    [newFile],
  );
  const pendingLinkSeq = newLink?.seq ?? null;
  const handleLinkRequestHandled = useCallback(
    (seq: number): void => consumeThreadLink(paneKey, seq),
    [paneKey],
  );
  const cardRequest = useMemo<PanelCardRequest | null>(
    () => (newCard ? { seq: newCard.seq, card: newCard.card } : null),
    [newCard],
  );
  const pendingCardSeq = newCard?.seq ?? null;
  const handleCardRequestHandled = useCallback(
    (seq: number): void => consumeThreadCard(paneKey, seq),
    [paneKey],
  );
  const pendingFileSeq = newFile?.seq ?? null;
  const handleFileRequestHandled = useCallback(
    (seq: number): void => consumeThreadFile(paneKey, seq),
    [paneKey],
  );
  const handleCommandsHandled = useCallback(
    (throughSeq: number): void => consumeThreadPanelCommands(paneKey, throughSeq),
    [paneKey],
  );

  useEffect(
    () => (): void => {
      if (pendingLinkSeq !== null) {
        consumeThreadLink(paneKey, pendingLinkSeq);
      }
    },
    [paneKey, pendingLinkSeq],
  );

  useEffect(
    () => (): void => {
      if (pendingFileSeq !== null) {
        consumeThreadFile(paneKey, pendingFileSeq);
      }
    },
    [paneKey, pendingFileSeq],
  );

  useEffect(
    () => (): void => {
      if (pendingCardSeq !== null) {
        consumeThreadCard(paneKey, pendingCardSeq);
      }
    },
    [paneKey, pendingCardSeq],
  );

  useShortcut('escape', onCollapse, {
    scope: 'global',
    enabled: closeOnEscape,
    description: 'Close artifacts',
    when: event =>
      !event.defaultPrevented &&
      !isFocusInOverlay() &&
      !containerRef.current?.querySelector('[data-maximized]'),
  });

  return (
    <div
      ref={containerRef}
      data-component='ThreadArtifactsPane'
      className='h-full w-full bg-background'
    >
      <PanelBoundary
        key={loadAttempt}
        fallback={<DelayedSpinner className='flex h-full items-center justify-center' />}
        message="Couldn't open the panel."
        reason='panel-failed'
        onRetry={retryPanelLoad}
        onClose={onCollapse}
        trackNames={{ retry: 'THREAD_PANEL_LOAD_RETRY', close: 'THREAD_PANEL_LOAD_CLOSE' }}
      >
        <Panel
          panelKey={paneKey}
          conversationId={conversationId}
          channelId={channelId}
          openRequests={openRequests}
          onOpenRequestsHandled={handleOpenRequestsHandled}
          linkRequest={linkRequest}
          onLinkRequestHandled={handleLinkRequestHandled}
          fileRequest={fileRequest}
          onFileRequestHandled={handleFileRequestHandled}
          cardRequest={cardRequest}
          onCardRequestHandled={handleCardRequestHandled}
          commandRequests={panelCommands}
          onCommandsHandled={handleCommandsHandled}
          onCollapse={onCollapse}
        />
      </PanelBoundary>
    </div>
  );
};

export default memo(ThreadArtifactsPane);
