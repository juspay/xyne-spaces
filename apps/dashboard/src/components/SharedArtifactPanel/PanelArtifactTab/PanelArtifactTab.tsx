import { useMemo, type ReactElement } from 'react';
import { ItemView, itemFromArtifact, type WorkspaceItemKind } from '../../workspaceItems';
import { AiBrowserItemView } from '../../AIScreen/Workspace/AiBrowserItemView';
import { AiDocItemView } from '../../AIScreen/Workspace/AiDocItemView';
import {
  ArtifactInlineView,
  artifactInlineActions,
} from '../../AIScreen/Workspace/ArtifactInlineView';
import { artifactKindIcon, artifactKindLabel } from '../../AIScreen/Workspace/artifactKinds';
import { useViewerActions } from '../../AIScreen/Workspace/viewerActions';
import type { PanelArtifactTabProps } from './PanelArtifactTab.types';

const SHARED_VIEWER_KINDS = new Set<WorkspaceItemKind>(['file', 'spec', 'preview']);

function ViewerActionSlot(): ReactElement | null {
  const node = useViewerActions();
  return node ? <>{node}</> : null;
}

export function PanelArtifactTab({
  artifact,
  shown,
  reviewGuide,
}: PanelArtifactTabProps): ReactElement {
  const item = useMemo(() => itemFromArtifact(artifact), [artifact]);

  if (item.kind === 'link' || item.kind === 'page') {
    return <AiBrowserItemView item={item} shown={shown} />;
  }

  return (
    <div data-component='PanelArtifactTab' className='flex h-full min-h-0 flex-col bg-background'>
      <div className='flex h-10 shrink-0 items-center gap-2 border-b border-border px-3'>
        {artifactKindIcon(artifact.kind, 'size-3.5 shrink-0 text-muted-foreground')}
        <span
          className='min-w-0 truncate text-sm font-medium text-foreground'
          title={artifact.title}
        >
          {artifact.title}
        </span>
        <span className='shrink-0 text-xs text-muted-foreground'>
          {artifactKindLabel(artifact.kind)}
        </span>
        <span className='ml-auto flex shrink-0 items-center gap-1'>
          <ViewerActionSlot />
          {artifactInlineActions(artifact)}
        </span>
      </div>
      <div className='min-h-0 flex-1'>
        {item.kind === 'html-doc' ? (
          <AiDocItemView item={item} />
        ) : SHARED_VIEWER_KINDS.has(item.kind) ? (
          <ItemView item={item} />
        ) : (
          <ArtifactInlineView artifact={artifact} appPane={null} reviewGuide={reviewGuide} />
        )}
      </div>
    </div>
  );
}
