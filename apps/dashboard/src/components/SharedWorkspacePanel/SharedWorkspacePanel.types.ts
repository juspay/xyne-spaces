import type { LiveArtifactLink } from '../../utils/clawLiveArtifacts';
import type {
  ConversationArtifact,
  PanelTabCommand,
} from '../../services/XyneAI/XyneAIArtifactsService';
import type { PanelCardRef } from '../../utils/threadPanelCards';

export interface PanelFile {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  size: number;
  liveArtifact?: LiveArtifactLink;
}

export type PanelTab =
  | { id: string; kind: 'home' }
  | { id: string; kind: 'artifact'; artifactId: string }
  | { id: string; kind: 'browser'; url: string | null }
  | { id: string; kind: 'file'; file: PanelFile }
  | { id: string; kind: 'card'; card: PanelCardRef };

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
  url: string | null;
}

export interface PanelFileRequest {
  seq: number;
  file: PanelFile;
}

export interface PanelCardRequest {
  seq: number;
  card: PanelCardRef;
}

export interface PanelCommandRequest {
  seq: number;
  command: PanelTabCommand;
}

export interface SharedWorkspacePanelProps {
  panelKey: string;
  conversationId: string | null;
  channelId?: string | null;
  openRequests?: readonly PanelOpenRequest[];
  onOpenRequestsHandled?: (throughSeq: number) => void;
  linkRequest?: PanelLinkRequest | null;
  onLinkRequestHandled?: (seq: number) => void;
  fileRequest?: PanelFileRequest | null;
  onFileRequestHandled?: (seq: number) => void;
  cardRequest?: PanelCardRequest | null;
  onCardRequestHandled?: (seq: number) => void;
  commandRequests?: readonly PanelCommandRequest[];
  onCommandsHandled?: (throughSeq: number) => void;
  onCollapse?: () => void;
}

export type HomeEntryId = 'changes' | 'previews' | 'artifacts' | 'links';

export interface HomeEntry {
  id: HomeEntryId;
  items: ConversationArtifact[];
}

export interface HomeSectionRequest {
  entryId: HomeEntryId;
  seq: number;
}

export type CardThumbnail =
  | { kind: 'image'; source: string; fit: 'top' | 'center'; video: boolean }
  | { kind: 'canvas'; canvasId: string }
  | { kind: 'markdown'; source: string }
  | { kind: 'diff'; source: string }
  | { kind: 'page'; source: string };
