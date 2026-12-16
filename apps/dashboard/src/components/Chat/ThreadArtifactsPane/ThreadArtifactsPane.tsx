import { Suspense, lazy, memo, useEffect, useMemo, useRef, type ReactElement } from 'react';
import type { WorkspaceOpenRequest } from '../../AIScreen/Workspace/WorkspacePane';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { useShortcut } from '../../../shortcuts';
import {
  consumeNewThreadArtifact,
  useThreadArtifactsPane,
} from '../../../hooks/useThreadArtifactsPane';
import type { ThreadArtifactsPaneProps } from './ThreadArtifactsPane.types';

const WorkspacePane = lazy(() =>
  import('../../AIScreen/Workspace/WorkspacePane').then(module => ({
    default: module.WorkspacePane,
  })),
);

const ARTIFACTS_OPEN_REQUEST: WorkspaceOpenRequest = { seq: 0, tab: 'artifacts' };

const OVERLAY_SELECTOR =
  '[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]';

const isFocusInOverlay = (): boolean =>
  document.activeElement instanceof HTMLElement &&
  !!document.activeElement.closest(OVERLAY_SELECTOR);

const ThreadArtifactsPane = ({
  conversationId,
  onCollapse,
  closeOnEscape = false,
}: ThreadArtifactsPaneProps): ReactElement => {
  const containerRef = useRef<HTMLDivElement>(null);
  const { newArtifact } = useThreadArtifactsPane(conversationId);
  const openRequest = useMemo<WorkspaceOpenRequest>(
    () =>
      newArtifact
        ? { seq: newArtifact.seq, tab: newArtifact.tab, openArtifactId: newArtifact.id }
        : ARTIFACTS_OPEN_REQUEST,
    [newArtifact],
  );
  const pendingSeq = newArtifact?.seq ?? null;

  useEffect(
    () => (): void => {
      if (pendingSeq !== null) {
        consumeNewThreadArtifact(conversationId, pendingSeq);
      }
    },
    [conversationId, pendingSeq],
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
      <Suspense fallback={<DelayedSpinner className='flex h-full items-center justify-center' />}>
        <WorkspacePane
          conversationId={conversationId}
          appPane={null}
          openRequest={openRequest}
          onCollapse={onCollapse}
        />
      </Suspense>
    </div>
  );
};

export default memo(ThreadArtifactsPane);
