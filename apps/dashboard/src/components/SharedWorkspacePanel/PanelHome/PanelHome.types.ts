import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import type { HomeSectionRequest } from '../SharedWorkspacePanel.types';

export interface PanelHomeProps {
  artifacts: readonly ConversationArtifact[];
  isLoading: boolean;
  isError: boolean;
  showConversationItems: boolean;
  onOpenArtifact: (artifactId: string) => void;
  onOpenBrowser: (url: string | null) => void;
  sectionRequest: HomeSectionRequest | null;
  onSectionShown: () => void;
}
