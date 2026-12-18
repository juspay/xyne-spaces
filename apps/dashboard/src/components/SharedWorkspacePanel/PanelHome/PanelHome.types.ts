import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import type { HomeSectionRequest } from '../SharedWorkspacePanel.types';

export type PanelHomeScope = 'conversation' | 'channel';

export interface PanelHomeProps {
  artifacts: readonly ConversationArtifact[];
  isLoading: boolean;
  isError: boolean;
  scope: PanelHomeScope | null;
  onOpenArtifact: (artifactId: string) => void;
  onOpenBrowser: (url: string | null) => void;
  sectionRequest: HomeSectionRequest | null;
  onSectionShown: () => void;
}
