import type { ConversationArtifact } from '../../../services/XyneAI/XyneAIArtifactsService';
import type { ReviewGuide } from '../../AIScreen/Workspace/reviewDiff';

export interface PanelArtifactTabProps {
  artifact: ConversationArtifact;
  shown: boolean;
  reviewGuide: ReviewGuide | null;
}
