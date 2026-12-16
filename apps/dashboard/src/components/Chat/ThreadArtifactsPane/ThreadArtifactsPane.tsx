import { Suspense, lazy, memo, useEffect, useMemo, useRef, type ReactElement } from 'react';
import type { PanelOpenRequest } from '../../SharedArtifactPanel/SharedArtifactPanel.types';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import { useShortcut } from '../../../shortcuts';
import {
  consumeNewThreadArtifact,
  useThreadArtifactsPane,
} from '../../../hooks/useThreadArtifactsPane';
import type { ThreadArtifactsPaneProps } from './ThreadArtifactsPane.types';

const SharedArtifactPanel = lazy(() =>
  import('../../SharedArtifactPanel/SharedArtifactPanel').then(module => ({
    default: module.SharedArtifactPanel,
  })),
);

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
  const openRequest = useMemo<PanelOpenRequest | null>(
    () => (newArtifact ? { seq: newArtifact.seq, artifactId: newArtifact.id } : null),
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
        <SharedArtifactPanel
          conversationId={conversationId}
          openRequest={openRequest}
          onCollapse={onCollapse}
        />
      </Suspense>
    </div>
  );
};

export default memo(ThreadArtifactsPane);
