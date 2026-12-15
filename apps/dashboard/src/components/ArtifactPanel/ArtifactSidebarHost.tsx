import type { ComponentProps, ReactElement } from 'react';
import { AppSidebarHost, type SidebarPanelDescriptor } from '../AppSidebarHost/AppSidebarHost';
import { ArtifactPanel } from './ArtifactPanel';
import {
  selectArtifactPanelExpanded,
  selectArtifactPanelShowing,
  useArtifactPanelSelector,
} from './artifactPanelStore';

const ARTIFACT_PANEL_SIZE = { default: 40, min: 25, max: 60 };
const ARTIFACT_PANEL_CONTENT = <ArtifactPanel />;

type ArtifactSidebarHostProps = ComponentProps<typeof AppSidebarHost> & {
  canShowArtifactPanel: boolean;
};

export const ArtifactSidebarHost = ({
  canShowArtifactPanel,
  panels,
  ...hostProps
}: ArtifactSidebarHostProps): ReactElement => {
  const isShowing = useArtifactPanelSelector(selectArtifactPanelShowing);
  const isExpanded = useArtifactPanelSelector(selectArtifactPanelExpanded);
  const artifactPanel: SidebarPanelDescriptor = {
    id: 'artifact',
    isActive: canShowArtifactPanel && isShowing,
    size: ARTIFACT_PANEL_SIZE,
    content: ARTIFACT_PANEL_CONTENT,
    maximized: isExpanded,
  };
  return <AppSidebarHost panels={[artifactPanel, ...panels]} {...hostProps} />;
};
