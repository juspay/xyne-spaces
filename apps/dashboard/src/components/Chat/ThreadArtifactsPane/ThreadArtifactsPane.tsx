import { Suspense, lazy, memo, useEffect, useMemo, type ReactElement } from 'react';
import type { WorkspaceOpenRequest } from '../../AIScreen/Workspace/WorkspacePane';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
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

const ThreadArtifactsPane = ({
  conversationId,
  onCollapse,
}: ThreadArtifactsPaneProps): ReactElement => {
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

  return (
    <div data-component='ThreadArtifactsPane' className='h-full w-full bg-background'>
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
