import { useMemo, type ReactElement } from 'react';
import { ItemView, itemFromArtifact, type WorkspaceItemKind } from '../../workspaceItems';
import { AiBrowserItemView } from '../../AIScreen/Workspace/AiBrowserItemView';
import { AiDocItemView } from '../../AIScreen/Workspace/AiDocItemView';
import {
  ArtifactInlineView,
  artifactInlineActions,
} from '../../AIScreen/Workspace/ArtifactInlineView';
import { useViewerActions } from '../../AIScreen/Workspace/viewerActions';
import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import { ArtifactAppPane } from '../../AIScreen/ReactArtifact/ArtifactAppPane';
import { useAppCreationMode } from '../../AIScreen/ReactArtifact/useAppCreationMode';
import type { PanelAppPaneProps, PanelArtifactTabProps } from './PanelArtifactTab.types';

const SHARED_VIEWER_KINDS = new Set<WorkspaceItemKind>(['file', 'spec', 'preview']);

export function PanelArtifactActions({
  artifact,
}: {
  artifact: ConversationArtifact | null;
}): ReactElement | null {
  const viewerAction = useViewerActions();
  const actions = artifact ? artifactInlineActions(artifact) : null;
  if (!viewerAction && !actions) return null;
  return (
    <span className='flex shrink-0 items-center gap-1'>
      {viewerAction}
      {actions}
    </span>
  );
}

function PanelAppPane({
  appId,
  versionId,
  conversationId,
  onClose,
}: PanelAppPaneProps): ReactElement {
  const mode = useAppCreationMode(appId, conversationId, versionId);
  const paneMode = useMemo(() => ({ ...mode, exit: onClose }), [mode, onClose]);
  return <ArtifactAppPane mode={paneMode} />;
}

export function PanelArtifactTab({
  artifact,
  shown,
  reviewGuide,
  onClose,
}: PanelArtifactTabProps): ReactElement {
  const item = useMemo(() => itemFromArtifact(artifact), [artifact]);

  if (item.kind === 'link' || item.kind === 'page') {
    return <AiBrowserItemView item={item} shown={shown} pageTools={false} />;
  }

  return (
    <div data-component='PanelArtifactTab' className='h-full min-h-0 bg-background'>
      {item.kind === 'html-doc' ? (
        <AiDocItemView item={item} />
      ) : SHARED_VIEWER_KINDS.has(item.kind) ? (
        <ItemView item={item} />
      ) : (
        <ArtifactInlineView
          artifact={artifact}
          appPane={
            artifact.kind === 'REACT_APP' ? (
              <PanelAppPane
                appId={artifact.openRef.refId}
                versionId={artifact.latestVersionRef ?? null}
                conversationId={artifact.conversationId}
                onClose={onClose}
              />
            ) : null
          }
          reviewGuide={reviewGuide}
        />
      )}
    </div>
  );
}
