import type { ReactElement } from 'react';
import CanvasScreen from '../Canvas/CanvasScreen';
import { AttachmentSidePanel } from '../FileViewer/FileViewerModal';
import { AttachmentViewerProvider } from '../FileViewer/attachmentViewerContext';
import {
  getAttachmentTabViewer,
  setArtifactPanelExpanded,
  type ArtifactTab,
} from './artifactPanelStore';

type TabOf<Kind extends ArtifactTab['kind']> = Extract<ArtifactTab, { kind: Kind }>;

const AttachmentTabContent = ({ tab }: { tab: TabOf<'attachment'> }): ReactElement => (
  <AttachmentViewerProvider value={getAttachmentTabViewer(tab)}>
    <AttachmentSidePanel />
  </AttachmentViewerProvider>
);

const CanvasTabContent = ({
  tab,
  isExpanded,
}: {
  tab: TabOf<'canvas'>;
  isExpanded: boolean;
}): ReactElement => (
  <CanvasScreen
    canvasId={tab.canvasId}
    isFullscreen={isExpanded}
    onToggleFullscreen={() => setArtifactPanelExpanded(!isExpanded)}
  />
);

export const ArtifactTabContent = ({
  tab,
  isExpanded,
}: {
  tab: Exclude<ArtifactTab, { kind: 'web' }>;
  isExpanded: boolean;
}): ReactElement => {
  switch (tab.kind) {
    case 'attachment':
      return <AttachmentTabContent tab={tab} />;
    case 'canvas':
      return <CanvasTabContent tab={tab} isExpanded={isExpanded} />;
  }
};
