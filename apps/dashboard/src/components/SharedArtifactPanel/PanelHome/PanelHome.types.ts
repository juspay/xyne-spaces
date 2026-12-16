import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';

export interface PanelHomeProps {
  artifacts: readonly ConversationArtifact[];
  isLoading: boolean;
  isError: boolean;
  onOpenArtifact: (artifactId: string) => void;
  onOpenBrowser: (url: string | null) => void;
}
