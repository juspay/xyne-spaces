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
import type { PanelRequest } from '../../SharedWorkspacePanel/SharedWorkspacePanel.types';
import type { SharedWorkspacePanel as SharedWorkspacePanelComponent } from '../../SharedWorkspacePanel/SharedWorkspacePanel';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { useShortcut } from '../../../shortcuts';
import {
  consumeThreadPanelQueue,
  dropThreadPanelRequests,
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

const ONE_SHOT_REQUESTS: ReadonlySet<PanelRequest['kind']> = new Set(['link', 'file', 'card']);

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
  const { panelQueue } = useThreadArtifactsPane(paneKey);
  const handleRequestsHandled = useCallback(
    (throughSeq: number): void => consumeThreadPanelQueue(paneKey, throughSeq),
    [paneKey],
  );

  useEffect(() => (): void => dropThreadPanelRequests(paneKey, ONE_SHOT_REQUESTS), [paneKey]);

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
          requests={panelQueue}
          onRequestsHandled={handleRequestsHandled}
          onCollapse={onCollapse}
        />
      </PanelBoundary>
    </div>
  );
};

export default memo(ThreadArtifactsPane);
