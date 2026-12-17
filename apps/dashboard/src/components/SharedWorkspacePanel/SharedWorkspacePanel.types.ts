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

export interface SharedWorkspacePanelProps {
  panelKey: string;
  conversationId: string | null;
  openRequest?: PanelOpenRequest | null;
  linkRequest?: PanelLinkRequest | null;
  onCollapse?: () => void;
}

export type HomeEntryId = 'changes' | 'previews' | 'artifacts' | 'files' | 'links';

export interface HomeEntry {
  id: HomeEntryId;
  items: ConversationArtifact[];
}

export interface HomeSectionRequest {
  entryId: HomeEntryId;
  seq: number;
}
