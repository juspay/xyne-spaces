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
  PanelFileRequest,
  PanelLinkRequest,
  PanelOpenRequest,
} from '../../SharedWorkspacePanel/SharedWorkspacePanel.types';
import type { SharedWorkspacePanel as SharedWorkspacePanelComponent } from '../../SharedWorkspacePanel/SharedWorkspacePanel';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { useShortcut } from '../../../shortcuts';
import {
  consumeNewThreadArtifact,
  consumeThreadFile,
  consumeThreadLink,
  consumeThreadPanelCommands,
  useThreadArtifactsPane,
} from '../../../hooks/useThreadArtifactsPane';
import type { ThreadArtifactsPaneProps } from './ThreadArtifactsPane.types';
import { ThreadPanelBoundary } from './ThreadPanelBoundary';

const loadSharedWorkspacePanel = (): LazyExoticComponent<typeof SharedWorkspacePanelComponent> =>
  lazy(() =>
    import('../../SharedWorkspacePanel/SharedWorkspacePanel').then(module => ({
      default: module.SharedWorkspacePanel,
    })),
  );

const SharedWorkspacePanel = loadSharedWorkspacePanel();

const OVERLAY_SELECTOR =
  '[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]';

const isFocusInOverlay = (): boolean =>
  document.activeElement instanceof HTMLElement &&
  !!document.activeElement.closest(OVERLAY_SELECTOR);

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
  const { newArtifact, newLink, newFile, panelCommands } = useThreadArtifactsPane(paneKey);
  const openRequest = useMemo<PanelOpenRequest | null>(
    () => (newArtifact ? { seq: newArtifact.seq, artifactId: newArtifact.id } : null),
    [newArtifact],
  );
  const linkRequest = useMemo<PanelLinkRequest | null>(
    () => (newLink ? { seq: newLink.seq, url: newLink.url } : null),
    [newLink],
  );
  const fileRequest = useMemo<PanelFileRequest | null>(
    () => (newFile ? { seq: newFile.seq, file: newFile.file } : null),
    [newFile],
  );
  const pendingSeq = newArtifact?.seq ?? null;
  const pendingLinkSeq = newLink?.seq ?? null;
  const handleLinkRequestHandled = useCallback(
    (seq: number): void => consumeThreadLink(paneKey, seq),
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
      if (pendingSeq !== null) {
        consumeNewThreadArtifact(paneKey, pendingSeq);
      }
    },
    [paneKey, pendingSeq],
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
      className='h-full w-full overflow-hidden bg-background'
    >
      <div className='h-full w-full animate-in fade-in-0 slide-in-from-right-3 duration-200 ease-out motion-reduce:animate-none'>
        <ThreadPanelBoundary
          key={loadAttempt}
          fallback={<DelayedSpinner className='flex h-full items-center justify-center' />}
          onRetry={retryPanelLoad}
          onClose={onCollapse}
        >
          <Panel
            panelKey={paneKey}
            conversationId={conversationId}
            channelId={channelId}
            openRequest={openRequest}
            linkRequest={linkRequest}
            onLinkRequestHandled={handleLinkRequestHandled}
            fileRequest={fileRequest}
            onFileRequestHandled={handleFileRequestHandled}
            commandRequests={panelCommands}
            onCommandsHandled={handleCommandsHandled}
            onCollapse={onCollapse}
          />
        </ThreadPanelBoundary>
      </div>
    </div>
  );
};

export default memo(ThreadArtifactsPane);
