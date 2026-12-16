import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';

export type PanelTab =
  | { id: string; kind: 'home' }
  | { id: string; kind: 'artifact'; artifactId: string }
  | { id: string; kind: 'browser'; url: string | null };

export interface PanelTabsState {
  tabs: PanelTab[];
  activeId: string;
}

export interface PanelOpenRequest {
  seq: number;
  artifactId: string;
}

export interface PanelLinkRequest {
  seq: number;
  url: string;
}

export interface SharedArtifactPanelProps {
  panelKey: string;
  conversationId: string | null;
  openRequest?: PanelOpenRequest | null;
  linkRequest?: PanelLinkRequest | null;
  onCollapse?: () => void;
}

export type HomeSectionId = 'artifacts' | 'files' | 'changes' | 'sources';

export interface HomeSection {
  id: HomeSectionId;
  label: string;
  artifacts: ConversationArtifact[];
}
